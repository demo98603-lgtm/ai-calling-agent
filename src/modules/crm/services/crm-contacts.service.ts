import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { CrmContact, LeadStatus } from '../entities/crm-contact.entity';
import { CrmLeadActivity } from '../entities/crm-lead-activity.entity';
import { CrmNotification } from '../entities/crm-notification.entity';
import { CreateCrmContactDto, UpdateCrmContactDto, LEAD_STATUSES } from '../dto/crm.dto';
import { EventsGateway } from '../../events/events.gateway';
import { normalizePhoneAndDetectCountry } from './phone-country.util';
import { LidMappingStoreService } from '../../../engine/identity/lid-mapping-store.service';

export interface ContactListFilters {
  leadStatus?: string;
  search?: string;
  destination?: string;
  assignedAgentId?: string;
  originAccountId?: string;
  sessionId?: string;
  travelDate?: string;
  minBudget?: number;
  maxBudget?: number;
  take?: number;
  skip?: number;
}

@Injectable()
export class CrmContactsService {
  constructor(
    @InjectRepository(CrmContact, 'data')
    private readonly contactRepo: Repository<CrmContact>,
    @InjectRepository(CrmLeadActivity, 'data')
    private readonly activityRepo: Repository<CrmLeadActivity>,
    @InjectRepository(CrmNotification, 'data')
    private readonly notifRepo: Repository<CrmNotification>,
    @Optional()
    private readonly eventsGateway?: EventsGateway,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {}

  private getLidStore(): LidMappingStoreService | undefined {
    try {
      return this.moduleRef?.get(LidMappingStoreService, { strict: false });
    } catch {
      return undefined;
    }
  }

  async list(filters: ContactListFilters) {
    const qb = this.contactRepo.createQueryBuilder('c').where('c.deletedAt IS NULL');

    if (filters.leadStatus && filters.leadStatus !== 'all') {
      qb.andWhere('c.leadStatus = :leadStatus', { leadStatus: filters.leadStatus });
    }
    if (filters.destination) {
      qb.andWhere('LOWER(c.destination) LIKE :dest', { dest: `%${filters.destination.toLowerCase()}%` });
    }
    if (filters.assignedAgentId) {
      qb.andWhere('c.assignedAgentId = :agentId', { agentId: filters.assignedAgentId });
    }
    if (filters.originAccountId && filters.originAccountId !== 'all') {
      qb.andWhere('c.originAccountId = :originAccountId', { originAccountId: filters.originAccountId });
    }
    if (filters.sessionId && filters.sessionId !== 'all') {
      qb.andWhere('c.sessionId = :sessionId', { sessionId: filters.sessionId });
    }
    if (filters.travelDate) {
      qb.andWhere('c.travelStartDate LIKE :td', { td: `%${filters.travelDate}%` });
    }
    if (typeof filters.minBudget === 'number' && !Number.isNaN(filters.minBudget)) {
      qb.andWhere('c.budget >= :minB', { minB: filters.minBudget });
    }
    if (typeof filters.maxBudget === 'number' && !Number.isNaN(filters.maxBudget)) {
      qb.andWhere('c.budget <= :maxB', { maxB: filters.maxBudget });
    }
    if (filters.search?.trim()) {
      const s = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(c.name) LIKE :s OR LOWER(c.whatsappNumber) LIKE :s OR LOWER(c.destination) LIKE :s OR LOWER(c.email) LIKE :s)',
        { s },
      );
    }

    qb.orderBy('c.lastContactAt', 'DESC', 'NULLS LAST')
      .addOrderBy('c.createdAt', 'DESC')
      .take(filters.take || 50)
      .skip(filters.skip || 0);

    const [items, total] = await qb.getManyAndCount();
    const lidStore = this.getLidStore();
    if (lidStore && items.length > 0) {
      const unresolved = items.filter(
        c => !c.phoneE164 && (c.chatId?.endsWith('@lid') || (c.whatsappNumber && c.whatsappNumber.length >= 14)),
      );
      if (unresolved.length > 0) {
        try {
          const lidKeys = Array.from(
            new Set(
              unresolved.flatMap(c => {
                const bare = (c.chatId || c.whatsappNumber || '').replace(/@.*$/, '').replace(/[^\d]/g, '');
                return [bare, `${bare}@lid`, c.chatId].filter(Boolean) as string[];
              }),
            ),
          );
          const mapped = await lidStore.phonesForLidsPersisted(lidKeys);
          for (const c of unresolved) {
            const bareKey = (c.chatId || c.whatsappNumber || '').replace(/@.*$/, '').replace(/[^\d]/g, '');
            const lidKey = `${bareKey}@lid`;
            const realPhone = mapped[bareKey] || mapped[lidKey] || (c.chatId ? mapped[c.chatId] : null);
            if (realPhone) {
              const info = normalizePhoneAndDetectCountry(realPhone);
              if (info.phoneE164) {
                c.whatsappNumber = info.cleanDigits;
                c.phoneE164 = info.phoneE164;
                c.phoneCountryCode = info.phoneCountryCode;
                c.country = info.country;
                if (!c.preferredCurrency && info.suggestedCurrency) {
                  c.preferredCurrency = info.suggestedCurrency;
                  c.currency = info.suggestedCurrency;
                }
                if (c.name.startsWith('+') || /^\d{13,}$/.test(c.name)) {
                  c.name = info.phoneCountryCode
                    ? `${info.phoneCountryCode} ${info.phoneE164.slice(info.phoneCountryCode.length)}`
                    : info.phoneE164;
                }
                await this.contactRepo.save(c).catch(() => undefined);
              }
            }
          }
        } catch {
          // Best-effort LID resolution for display
        }
      }
    }
    const counts = await this.getStatusCounts();
    return { items, total, counts };
  }

  async getStatusCounts(): Promise<Record<string, number>> {
    const rows = await this.contactRepo
      .createQueryBuilder('c')
      .select('c.leadStatus', 'status')
      .addSelect('COUNT(*)', 'cnt')
      .where('c.deletedAt IS NULL')
      .groupBy('c.leadStatus')
      .getRawMany<{ status: string; cnt: string }>();

    const counts: Record<string, number> = { all: 0 };
    for (const st of LEAD_STATUSES) counts[st] = 0;
    for (const r of rows) {
      const n = parseInt(r.cnt, 10) || 0;
      counts[r.status] = n;
      counts.all += n;
    }
    return counts;
  }

  async findById(id: string): Promise<CrmContact> {
    const contact = await this.contactRepo.findOne({ where: { id, deletedAt: IsNull() } });
    if (!contact) throw new NotFoundException('CRM contact not found');
    return contact;
  }

  async findOrCreateFromWhatsApp(params: {
    whatsappNumber: string;
    chatId?: string;
    sessionId?: string;
    name?: string;
    messagePreview?: string;
    source?: string;
    originAccountId?: string;
    originAccountName?: string;
  }): Promise<{ contact: CrmContact; created: boolean }> {
    let rawPhone = params.whatsappNumber;
    const lidStore = this.getLidStore();
    if (lidStore && (/@lid$/i.test(params.chatId || '') || rawPhone.replace(/[^\d]/g, '').length >= 14)) {
      const bare = (params.chatId || rawPhone).replace(/@.*$/, '').replace(/[^\d]/g, '');
      const mappedPhone =
        (await lidStore.findPhoneForLid(bare).catch(() => null)) ||
        (await lidStore.findPhoneForLid(`${bare}@lid`).catch(() => null));
      if (mappedPhone) {
        rawPhone = mappedPhone;
      }
    }
    const phoneInfo = normalizePhoneAndDetectCountry(rawPhone, rawPhone !== params.whatsappNumber ? undefined : params.chatId);
    const cleanPhone = phoneInfo.cleanDigits || params.whatsappNumber.replace(/[^\d]/g, '') || params.whatsappNumber;
    const whereClauses: Array<Record<string, unknown>> = [];
    if (params.chatId) whereClauses.push({ chatId: params.chatId, deletedAt: IsNull() });
    whereClauses.push({ whatsappNumber: cleanPhone, deletedAt: IsNull() });
    if (phoneInfo.phoneE164) whereClauses.push({ phoneE164: phoneInfo.phoneE164, deletedAt: IsNull() });

    let contact = await this.contactRepo.findOne({
      where: whereClauses as any,
    });

    if (!contact) {
      contact = await this.contactRepo.save(
        this.contactRepo.create({
          name: params.name?.trim() || phoneInfo.phoneE164 || `+${cleanPhone}`,
          whatsappNumber: cleanPhone,
          phoneE164: phoneInfo.phoneE164,
          phoneCountryCode: phoneInfo.phoneCountryCode,
          country: phoneInfo.country,
          preferredCurrency: phoneInfo.suggestedCurrency || 'INR',
          currency: phoneInfo.suggestedCurrency || 'INR',
          currencyConfirmedByCustomer: false,
          chatId: params.chatId || null,
          sessionId: params.sessionId || null,
          originAccountId: params.originAccountId || null,
          originAccountName: params.originAccountName || null,
          leadStatus: 'new',
          source: params.source || 'whatsapp',
          lastContactAt: new Date(),
          lastMessagePreview: params.messagePreview || null,
          aiEnabled: true,
        }),
      );

      await this.logActivity(contact.id, 'created', `New WhatsApp inquiry received from ${contact.name}`);
      await this.createNotification(
        'New WhatsApp Lead',
        `${contact.name} (+${cleanPhone}) started a conversation.`,
        'lead',
        'contact',
        contact.id,
      );
      this.eventsGateway?.emitCrmUpdate('crm:contact_updated', { contact, action: 'created' });
      return { contact, created: true };
    }

    let changed = false;
    if (params.name?.trim() && (contact.name.startsWith('+') || contact.name === 'WhatsApp User')) {
      contact.name = params.name.trim();
      changed = true;
    }
    if (params.chatId && !contact.chatId) {
      contact.chatId = params.chatId;
      changed = true;
    }
    if (params.sessionId && !contact.sessionId) {
      contact.sessionId = params.sessionId;
      changed = true;
    }
    if (!contact.phoneE164 && phoneInfo.phoneE164) {
      contact.phoneE164 = phoneInfo.phoneE164;
      changed = true;
    }
    if (!contact.phoneCountryCode && phoneInfo.phoneCountryCode) {
      contact.phoneCountryCode = phoneInfo.phoneCountryCode;
      changed = true;
    }
    if (!contact.country && phoneInfo.country) {
      contact.country = phoneInfo.country;
      changed = true;
    }
    if (!contact.preferredCurrency && phoneInfo.suggestedCurrency) {
      contact.preferredCurrency = phoneInfo.suggestedCurrency;
      if (!contact.currency || contact.currency === 'INR') {
        contact.currency = phoneInfo.suggestedCurrency;
      }
      changed = true;
    }
    contact.lastContactAt = new Date();
    if (params.messagePreview) {
      contact.lastMessagePreview = params.messagePreview.slice(0, 300);
    }
    changed = true;

    if (changed) {
      contact = await this.contactRepo.save(contact);
      this.eventsGateway?.emitCrmUpdate('crm:contact_updated', { contact, action: 'updated' });
    }
    return { contact, created: false };
  }

  async create(dto: CreateCrmContactDto): Promise<CrmContact> {
    const phoneInfo = normalizePhoneAndDetectCountry(dto.whatsappNumber);
    const cleanPhone = phoneInfo.cleanDigits || dto.whatsappNumber.replace(/[^\d]/g, '') || dto.whatsappNumber;
    const resolvedCurrency = (dto.preferredCurrency || dto.currency || phoneInfo.suggestedCurrency || 'INR').toUpperCase();
    const contact = await this.contactRepo.save(
      this.contactRepo.create({
        ...dto,
        whatsappNumber: cleanPhone,
        phoneE164: phoneInfo.phoneE164,
        phoneCountryCode: dto.phoneCountryCode ?? phoneInfo.phoneCountryCode,
        country: dto.country ?? phoneInfo.country,
        preferredCurrency: resolvedCurrency,
        currency: resolvedCurrency,
        nextFollowUpAt: dto.nextFollowUpAt ? new Date(dto.nextFollowUpAt) : null,
        lastContactAt: new Date(),
      }),
    );
    await this.logActivity(contact.id, 'created', `Contact "${contact.name}" created in CRM`);
    this.eventsGateway?.emitCrmUpdate('crm:contact_updated', { contact, action: 'created' });
    return contact;
  }

  async update(id: string, dto: UpdateCrmContactDto, performedById?: string): Promise<CrmContact> {
    const contact = await this.findById(id);
    const oldStatus = contact.leadStatus;
    const oldAgent = contact.assignedAgentId;

    const parseOptionalDate = (val: unknown, fieldName: string, current: Date | null): Date | null => {
      if (val === undefined) return current;
      if (val === null || val === '') return null;
      const d = val instanceof Date ? val : new Date(String(val));
      if (Number.isNaN(d.getTime())) {
        throw new BadRequestException(`Invalid ${fieldName} date`);
      }
      return d;
    };

    Object.assign(contact, {
      ...dto,
      nextFollowUpAt: parseOptionalDate(dto.nextFollowUpAt, 'nextFollowUpAt', contact.nextFollowUpAt ?? null),
      lastContactAt: parseOptionalDate(dto.lastContactAt, 'lastContactAt', contact.lastContactAt ?? null),
    });

    const saved = await this.contactRepo.save(contact);

    if (dto.leadStatus && dto.leadStatus !== oldStatus) {
      await this.logActivity(
        saved.id,
        'status_change',
        `Lead status changed from ${oldStatus} to ${dto.leadStatus}`,
        performedById,
        oldStatus,
        dto.leadStatus,
      );
      this.eventsGateway?.emitCrmUpdate('crm:lead_status_changed', {
        contactId: saved.id,
        oldStatus,
        newStatus: dto.leadStatus,
      });
    }

    if (dto.assignedAgentId !== undefined && dto.assignedAgentId !== oldAgent) {
      await this.logActivity(
        saved.id,
        'assigned',
        dto.assignedAgentId ? `Assigned to employee ${dto.assignedAgentId}` : 'Unassigned employee',
        performedById,
      );
    }

    this.eventsGateway?.emitCrmUpdate('crm:contact_updated', { contact: saved, action: 'updated' });
    return saved;
  }

  /**
   * Automatically updates travel requirements extracted by AI from conversation and advances status
   * from 'new' -> 'engaged' or 'qualified' when core criteria (destination + dates/travellers/budget) are collected.
   * Never marks a contact as 'booked' automatically.
   */
  async applyAiExtractedRequirements(
    contactId: string,
    extracted: Partial<{
      name: string;
      destination: string;
      travelStartDate: string;
      returnDate: string;
      adults: number;
      children: number;
      childrenAges: string;
      rooms: number;
      budget: number;
      tripDuration: string;
      hotelPreference: string;
      transportPreference: string;
      specialRequirements: string;
      preferredCurrency: string;
      isHotIntent: boolean;
      travelType: string;
      departureCity: string;
      dateFlexibility: string;
      asksItinerary: boolean;
      objectionType: string;
      handoverReason: string;
      intent: string;
      isAmbiguousTotalPackage: boolean;
      preferredLanguage: string;
      dateDurationConflict: unknown;
      packageQueryType: string;
      requestedLimit: number;
      maxBudgetInr: number;
      packageNameQuery: string;
    }>,
  ): Promise<CrmContact> {
    const contact = await this.findById(contactId);
    const updatedFields: string[] = [];
    const noteExtras: string[] = [];
    const hasDateConflict = Boolean(extracted.dateDurationConflict);

    for (const [k, v] of Object.entries(extracted)) {
      if (v === undefined || v === null || v === '') continue;
      if (
        [
          'isHotIntent',
          'asksItinerary',
          'objectionType',
          'handoverReason',
          'intent',
          'isAmbiguousTotalPackage',
          'preferredLanguage',
          'dateDurationConflict',
          'packageQueryType',
          'requestedLimit',
          'maxBudgetInr',
          'packageNameQuery',
        ].includes(k)
      ) {
        continue;
      }
      if (hasDateConflict && ['travelStartDate', 'returnDate', 'tripDuration'].includes(k)) {
        continue;
      }
      if (k === 'travelType' && typeof v === 'string') {
        noteExtras.push(`Trip Type: ${v}`);
        updatedFields.push('travelType');
        continue;
      }
      if (k === 'departureCity' && typeof v === 'string') {
        noteExtras.push(`From: ${v}`);
        updatedFields.push('departureCity');
        continue;
      }
      if (k === 'dateFlexibility' && typeof v === 'string') {
        noteExtras.push(`Dates: ${v}`);
        continue;
      }
      if (k === 'name' && !contact.name.startsWith('+') && contact.name !== 'WhatsApp User') continue;
      if (k === 'preferredCurrency' && typeof v === 'string') {
        const code = v.toUpperCase();
        contact.preferredCurrency = code;
        contact.currency = code;
        contact.currencyConfirmedByCustomer = true;
        updatedFields.push('preferredCurrency');
        continue;
      }
      (contact as unknown as Record<string, unknown>)[k] = v;
      updatedFields.push(k);
    }

    if (noteExtras.length > 0) {
      const existingNotes = contact.specialRequirements ? contact.specialRequirements.split(' | ') : [];
      const merged = Array.from(new Set([...existingNotes, ...noteExtras]));
      contact.specialRequirements = merged.join(' | ');
    }

    const oldStatus = contact.leadStatus;
    const hasDestination = Boolean(contact.destination?.trim());
    const hasDatesOrDuration = Boolean(contact.travelStartDate?.trim() || contact.tripDuration?.trim());
    const hasTravellers = Boolean(contact.adults && contact.adults > 0);
    const hasBudget = Boolean(contact.budget && contact.budget > 0);

    if (extracted.isHotIntent && ['new', 'engaged', 'qualified'].includes(contact.leadStatus)) {
      contact.leadStatus = 'hot';
    } else if (contact.leadStatus === 'new') {
      if (hasDestination && hasDatesOrDuration && (hasTravellers || hasBudget)) {
        contact.leadStatus = 'qualified';
      } else if (updatedFields.length > 0) {
        contact.leadStatus = 'engaged';
      }
    } else if (contact.leadStatus === 'engaged' && hasDestination && hasDatesOrDuration && (hasTravellers || hasBudget)) {
      contact.leadStatus = 'qualified';
    }

    const saved = await this.contactRepo.save(contact);

    if (updatedFields.length > 0 || oldStatus !== saved.leadStatus) {
      await this.logActivity(
        saved.id,
        'ai_extracted',
        updatedFields.length > 0
          ? `AI collected travel details: ${updatedFields.join(', ')}`
          : `Lead promoted to ${saved.leadStatus} based on high-intent conversation`,
        undefined,
        oldStatus !== saved.leadStatus ? oldStatus : undefined,
        oldStatus !== saved.leadStatus ? saved.leadStatus : undefined,
      );
      this.eventsGateway?.emitCrmUpdate('crm:contact_updated', { contact: saved, action: 'updated' });
    }
    return saved;
  }

  async softDelete(id: string): Promise<void> {
    const contact = await this.findById(id);
    contact.deletedAt = new Date();
    await this.contactRepo.save(contact);
    this.eventsGateway?.emitCrmUpdate('crm:contact_updated', { contactId: id, action: 'deleted' });
  }

  async getActivities(contactId: string): Promise<CrmLeadActivity[]> {
    return this.activityRepo.find({
      where: { contactId },
      order: { createdAt: 'DESC' },
      take: 50,
    });
  }

  async logActivity(
    contactId: string,
    type: string,
    description: string,
    performedById?: string,
    oldStatus?: string,
    newStatus?: string,
    metadata?: Record<string, unknown>,
  ): Promise<CrmLeadActivity> {
    return this.activityRepo.save(
      this.activityRepo.create({
        contactId,
        type,
        description,
        performedById: performedById || null,
        oldStatus: oldStatus || null,
        newStatus: newStatus || null,
        metadata: metadata || null,
      }),
    );
  }

  async createNotification(
    title: string,
    message: string,
    type: string,
    entityType?: string,
    entityId?: string,
  ): Promise<void> {
    const notif = await this.notifRepo.save(
      this.notifRepo.create({
        title,
        message,
        type,
        entityType: entityType || null,
        entityId: entityId || null,
        isRead: false,
      }),
    );
    this.eventsGateway?.emitCrmUpdate('crm:notification', { notification: notif });
  }

  async exportCsv(filters: ContactListFilters): Promise<string> {
    const { items } = await this.list({ ...filters, take: 5000, skip: 0 });
    const headers = [
      'Name',
      'WhatsApp Number',
      'Email',
      'Destination',
      'Travel Date',
      'Return Date',
      'Adults',
      'Children',
      'Rooms',
      'Budget',
      'Currency',
      'Lead Status',
      'Source',
      'Last Contact',
    ];
    const escape = (val: unknown) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const rows = items.map(c =>
      [
        c.name,
        c.whatsappNumber,
        c.email || '',
        c.destination || '',
        c.travelStartDate || '',
        c.returnDate || '',
        c.adults ?? '',
        c.children ?? '',
        c.rooms ?? '',
        c.budget ?? '',
        c.currency,
        c.leadStatus,
        c.source,
        c.lastContactAt ? new Date(c.lastContactAt).toISOString() : '',
      ]
        .map(escape)
        .join(','),
    );
    return [headers.join(','), ...rows].join('\n');
  }

  async importContacts(rows: Array<Partial<CreateCrmContactDto>>): Promise<{ imported: number }> {
    let imported = 0;
    for (const row of rows) {
      if (!row.whatsappNumber?.trim()) continue;
      await this.create({
        name: row.name?.trim() || row.whatsappNumber.trim(),
        whatsappNumber: row.whatsappNumber.trim(),
        email: row.email,
        destination: row.destination,
        travelStartDate: row.travelStartDate,
        budget: typeof row.budget === 'number' ? row.budget : undefined,
        leadStatus: (row.leadStatus as LeadStatus) || 'new',
        source: row.source || 'import',
      });
      imported++;
    }
    return { imported };
  }
}
