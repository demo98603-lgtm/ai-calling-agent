import 'reflect-metadata';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CrmContact } from '../../crm/entities/crm-contact.entity';
import { CrmTag } from '../../crm/entities/crm-tag.entity';
import { CrmContactTag } from '../../crm/entities/crm-contact-tag.entity';
import { VoiceCall } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from '../entities/voice-agent-settings.entity';
import { VoiceCampaign } from '../entities/voice-campaign.entity';
import { VoiceWebhookLog } from '../entities/voice-webhook-log.entity';
import { VoiceCallTag } from '../entities/voice-call-tag.entity';
import { VoiceCampaignTag } from '../entities/voice-campaign-tag.entity';
import { CreateCrmTagsTables1795000000000 } from '../../../database/migrations/1795000000000-CreateCrmTagsTables';
import { VoiceTagsService } from '../services/voice-tags.service';
import { VoiceCallingService } from '../services/voice-calling.service';
import { VoiceCallingController } from '../voice-calling.controller';
import { ApiKeyRole } from '../../auth/entities/api-key.entity';
import { REQUIRED_ROLE_KEY } from '../../auth/decorators/auth.decorators';

describe('Voice Calling Phase B — Latest Data First & Persistent CRM Tag System', () => {
  let dataSource: DataSource;
  let tagsService: VoiceTagsService;
  let voiceService: VoiceCallingService;

  const mockContactsService = {
    findOrCreateByPhone: jest.fn(),
    findById: jest.fn(async (id: string) => dataSource.getRepository(CrmContact).findOne({ where: { id } })),
    list: jest.fn(async () => ({ items: await dataSource.getRepository(CrmContact).find() })),
    update: jest.fn(),
    isPhoneOptedOut: jest.fn().mockResolvedValue(false),
  };
  const mockFollowUpsService = {
    create: jest.fn(),
    list: jest.fn().mockResolvedValue({ items: [] }),
  };
  const mockPackagesService = {
    findAll: jest.fn().mockResolvedValue([]),
  };
  const mockAiEngine = {
    analyzeCompletedCall: jest.fn(),
  };
  const mockTwilioProvider = {
    hangupCall: jest.fn(),
    initiateCall: jest.fn(),
  };

  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        CrmContact,
        CrmTag,
        CrmContactTag,
        VoiceCall,
        VoiceCallTranscript,
        VoiceAgentSettings,
        VoiceCampaign,
        VoiceWebhookLog,
        VoiceCallTag,
        VoiceCampaignTag,
      ],
      synchronize: false,
    });
    await dataSource.initialize();
    await dataSource.synchronize();

    const qr = dataSource.createQueryRunner();
    const migration = new CreateCrmTagsTables1795000000000();
    await migration.down(qr);
    await migration.up(qr);
    await qr.release();

    tagsService = new VoiceTagsService(
      dataSource.getRepository(CrmTag),
      dataSource.getRepository(CrmContactTag),
      dataSource.getRepository(VoiceCallTag),
      dataSource.getRepository(VoiceCampaignTag),
      dataSource.getRepository(CrmContact),
      dataSource.getRepository(VoiceCall),
      dataSource.getRepository(VoiceCampaign),
    );

    voiceService = new VoiceCallingService(
      dataSource.getRepository(VoiceCall),
      dataSource.getRepository(VoiceCallTranscript),
      dataSource.getRepository(VoiceAgentSettings),
      dataSource.getRepository(VoiceCampaign),
      dataSource.getRepository(VoiceWebhookLog),
      {} as never,
      mockTwilioProvider as never,
      {} as never,
      mockAiEngine as never,
      mockContactsService as never,
      mockFollowUpsService as never,
      mockPackagesService as never,
      undefined,
      undefined,
      tagsService,
    );
  });

  afterEach(async () => {
    jest.clearAllMocks();
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  describe('Migration CreateCrmTagsTables1795000000000', () => {
    it('creates all 4 tag tables idempotently and reverses cleanly without touching core tables', async () => {
      const qr = dataSource.createQueryRunner();
      const migration = new CreateCrmTagsTables1795000000000();

      // Calling up() a second time should remain safe/idempotent
      await migration.up(qr);

      expect(await qr.hasTable('crm_tags')).toBe(true);
      expect(await qr.hasTable('crm_contact_tags')).toBe(true);
      expect(await qr.hasTable('voice_call_tags')).toBe(true);
      expect(await qr.hasTable('voice_campaign_tags')).toBe(true);

      await migration.down(qr);

      expect(await qr.hasTable('crm_tags')).toBe(false);
      expect(await qr.hasTable('crm_contact_tags')).toBe(false);
      expect(await qr.hasTable('voice_call_tags')).toBe(false);
      expect(await qr.hasTable('voice_campaign_tags')).toBe(false);

      // Core CRM/Voice tables remain intact
      expect(await qr.hasTable('crm_contacts')).toBe(true);
      expect(await qr.hasTable('voice_calls')).toBe(true);
      expect(await qr.hasTable('voice_campaigns')).toBe(true);
      await qr.release();
    });
  });

  describe('VoiceTagsService CRUD & Validation', () => {
    it('creates, lists, updates, and deletes tags with normalized slugs', async () => {
      const vip = await tagsService.createTag({ name: 'VIP Client', color: '#16a34a' });
      expect(vip.slug).toBe('vip-client');
      expect(vip.color).toBe('#16a34a');

      const all = await tagsService.listTags();
      expect(all).toHaveLength(1);
      expect(all[0].name).toBe('VIP Client');

      const updated = await tagsService.updateTag(vip.id, { name: 'VIP Gold', color: '#ca8a04' });
      expect(updated.name).toBe('VIP Gold');
      expect(updated.slug).toBe('vip-gold');
      expect(updated.color).toBe('#ca8a04');

      await tagsService.deleteTag(vip.id);
      expect(await tagsService.listTags()).toHaveLength(0);
    });

    it('rejects duplicate names/slugs case-insensitively and invalid input', async () => {
      await tagsService.createTag({ name: 'Hot Lead' });
      await expect(tagsService.createTag({ name: '  hot   lead ' })).rejects.toThrow(ConflictException);
      await expect(tagsService.createTag({ name: '' })).rejects.toThrow(BadRequestException);
      await expect(tagsService.createTag({ name: 'A' })).rejects.toThrow(BadRequestException);
      await expect(tagsService.createTag({ name: 'Valid Name', color: 'red' })).rejects.toThrow(BadRequestException);
    });

    it('strictly rejects reserved DND/Opt-Out tag names to keep DND separate from tags', async () => {
      await expect(tagsService.createTag({ name: 'DND' })).rejects.toThrow(BadRequestException);
      await expect(tagsService.createTag({ name: 'Opt-Out' })).rejects.toThrow(BadRequestException);
      await expect(tagsService.createTag({ name: 'Do Not Disturb' })).rejects.toThrow(BadRequestException);
    });

    it('assigns and removes tags on calls, contacts, and campaigns without duplicates or orphans', async () => {
      const tagA = await tagsService.createTag({ name: 'Goa Package' });
      const tagB = await tagsService.createTag({ name: 'Callback Requested' });

      const contact = await dataSource.getRepository(CrmContact).save({
        id: 'contact-1',
        whatsappNumber: '+919999900001',
        phone: '+919999900001',
        normalizedPhone: '919999900001',
        name: 'Rohan',
        optOut: false,
      });
      const call = await dataSource.getRepository(VoiceCall).save({
        id: 'call-1',
        phoneNumber: '+919999900001',
        normalizedPhone: '919999900001',
        contactId: contact.id,
        status: 'completed',
      });
      const campaign = await dataSource.getRepository(VoiceCampaign).save({
        id: 'camp-1',
        name: 'Winter Promo',
        status: 'draft',
      });

      await tagsService.addCallTag(call.id, { tagId: tagA.id });
      await tagsService.addCallTag(call.id, { tagId: tagA.id }); // duplicate ignored
      const assignedCallTags = await tagsService.addCallTag(call.id, { tagId: tagB.id });
      expect(assignedCallTags.map(t => t.id)).toEqual([tagA.id, tagB.id]);

      const assignedContactTags = await tagsService.addContactTag(contact.id, { tagId: tagA.id });
      expect(assignedContactTags.map(t => t.id)).toEqual([tagA.id]);

      const assignedCampaignTags = await tagsService.addCampaignTag(campaign.id, { tagId: tagB.id });
      expect(assignedCampaignTags.map(t => t.id)).toEqual([tagB.id]);

      const afterRemove = await tagsService.removeCallTag(call.id, tagB.id);
      expect(afterRemove.map(t => t.id)).toEqual([tagA.id]);

      // Deleting tagA cascades/cleans up join rows without leaving orphans
      await tagsService.deleteTag(tagA.id);
      expect(await tagsService.getCallTags(call.id)).toEqual([]);
      expect(await tagsService.getContactTags(contact.id)).toEqual([]);
      expect(await tagsService.getCampaignTags(campaign.id).then(res => res.map(t => t.id))).toEqual([tagB.id]);
    });
  });

  describe('VoiceCallingService Server-Side Sorting & Multi-Tag Filtering', () => {
    it('sorts calls deterministically by createdAt DESC, id DESC across pages and respects allowlisted sortBy', async () => {
      const callRepo = dataSource.getRepository(VoiceCall);
      const sameTime = new Date('2026-12-10T10:00:00.000Z');
      const newerTime = new Date('2026-12-11T10:00:00.000Z');
      const olderTime = new Date('2026-12-09T10:00:00.000Z');

      await callRepo.save([
        {
          id: 'call-a',
          phoneNumber: '111',
          normalizedPhone: '111',
          status: 'completed',
          durationSeconds: 20,
          createdAt: sameTime,
        },
        {
          id: 'call-c',
          phoneNumber: '222',
          normalizedPhone: '222',
          status: 'completed',
          durationSeconds: 90,
          createdAt: sameTime,
        },
        {
          id: 'call-old',
          phoneNumber: '333',
          normalizedPhone: '333',
          status: 'failed',
          durationSeconds: 120,
          createdAt: olderTime,
        },
        {
          id: 'call-new',
          phoneNumber: '444',
          normalizedPhone: '444',
          status: 'completed',
          durationSeconds: 10,
          createdAt: newerTime,
        },
      ]);

      const page1 = await voiceService.listCalls({ take: 2, skip: 0 });
      expect(page1.total).toBe(4);
      expect(page1.items.map(c => c.id)).toEqual(['call-new', 'call-c']);

      const page2 = await voiceService.listCalls({ take: 2, skip: 2 });
      expect(page2.items.map(c => c.id)).toEqual(['call-a', 'call-old']);

      // Unsupported sortBy safely falls back to createdAt DESC
      const invalidSort = await voiceService.listCalls({ sortBy: 'nonExistentColumn; DROP TABLE', sortOrder: 'ASC' });
      expect(invalidSort.items.map(c => c.id)).toEqual(['call-old', 'call-a', 'call-c', 'call-new']);

      // Explicit durationSeconds DESC
      const byDuration = await voiceService.listCalls({ sortBy: 'durationSeconds', sortOrder: 'DESC' });
      expect(byDuration.items.map(c => c.id)).toEqual(['call-old', 'call-c', 'call-a', 'call-new']);
    });

    it('filters calls and overview recentCalls by multiple tags (OR vs AND) across call & contact tags', async () => {
      const tagGoa = await tagsService.createTag({ name: 'Goa' });
      const tagVip = await tagsService.createTag({ name: 'VIP' });

      const contactVip = await dataSource.getRepository(CrmContact).save({
        id: 'c-vip',
        whatsappNumber: '+919800000001',
        phone: '+919800000001',
        normalizedPhone: '919800000001',
        name: 'Meera',
        optOut: false,
      });
      await tagsService.addContactTag(contactVip.id, { tagId: tagVip.id });

      await dataSource.getRepository(VoiceCall).save([
        {
          id: 'call-both',
          phoneNumber: '+919800000001',
          normalizedPhone: '919800000001',
          crmContactId: contactVip.id,
          status: 'completed',
          createdAt: new Date('2026-12-12T10:00:00Z'),
        },
        {
          id: 'call-goa-only',
          phoneNumber: '+919800000002',
          normalizedPhone: '919800000002',
          status: 'completed',
          createdAt: new Date('2026-12-12T11:00:00Z'),
        },
        {
          id: 'call-none',
          phoneNumber: '+919800000003',
          normalizedPhone: '919800000003',
          status: 'failed',
          createdAt: new Date('2026-12-12T12:00:00Z'),
        },
      ]);

      await tagsService.addCallTag('call-both', { tagId: tagGoa.id });
      await tagsService.addCallTag('call-goa-only', { tagId: tagGoa.id });

      // OR match across tagGoa and tagVip -> call-goa-only (newest) then call-both
      const anyRes = await voiceService.listCalls({
        tagIds: [tagGoa.id, tagVip.id],
        tagMatch: 'any',
      });
      expect(anyRes.items.map(c => c.id)).toEqual(['call-goa-only', 'call-both']);

      // AND match -> only call-both has both Goa (call tag) and VIP (contact tag)
      const allRes = await voiceService.listCalls({
        tagIds: [tagGoa.id, tagVip.id],
        tagMatch: 'all',
      });
      expect(allRes.items.map(c => c.id)).toEqual(['call-both']);

      // Combined with status filter
      const combined = await voiceService.listCalls({
        status: 'failed',
        tagIds: [tagGoa.id],
      });
      expect(combined.items).toHaveLength(0);

      // Overview stats returns bounded recentCalls ordered newest first with hydrated tags
      const overview = await voiceService.getOverviewStats({ range: '30d', tagIds: [tagGoa.id], tagMatch: 'any' });
      expect(overview.recentCalls.map((c: { id: string }) => c.id)).toEqual(['call-goa-only', 'call-both']);
      expect(overview.recentCalls[1].contactTags.map((t: { id: string }) => t.id)).toEqual([tagVip.id]);
    });

    it('sorts campaigns newest-first and filters by campaign tags', async () => {
      const promoTag = await tagsService.createTag({ name: 'Promo' });
      await dataSource.getRepository(VoiceCampaign).save([
        { id: 'camp-1', name: 'Older Campaign', status: 'draft', createdAt: new Date('2026-12-01T10:00:00Z') },
        { id: 'camp-2', name: 'Newer Campaign', status: 'running', createdAt: new Date('2026-12-10T10:00:00Z') },
      ]);
      await tagsService.addCampaignTag('camp-1', { tagId: promoTag.id });

      const all = await voiceService.listCampaigns();
      expect(all.map(c => c.id)).toEqual(['camp-2', 'camp-1']);

      const filtered = await voiceService.listCampaigns({ tagIds: [promoTag.id] });
      expect(filtered.map(c => c.id)).toEqual(['camp-1']);
      expect(filtered[0].tags.map((t: { id: string }) => t.id)).toEqual([promoTag.id]);
    });

    it('preserves DND enforcement regardless of tags and preserves tags during AI analysis updates', async () => {
      const vipTag = await tagsService.createTag({ name: 'VIP' });
      const dndContact = await dataSource.getRepository(CrmContact).save({
        id: 'dnd-1',
        whatsappNumber: '+919900009999',
        phone: '+919900009999',
        normalizedPhone: '919900009999',
        name: 'DND Customer',
        optOut: true,
      });
      await tagsService.addContactTag(dndContact.id, { tagId: vipTag.id });
      mockContactsService.isPhoneOptedOut.mockResolvedValueOnce(true);

      await dataSource.getRepository(VoiceAgentSettings).save({
        id: 'settings-1',
        dndCheckEnabled: true,
        workingHoursStart: '00:00',
        workingHoursEnd: '23:59',
        timezone: 'Asia/Kolkata',
      });

      await expect(voiceService.initiateOutboundCall({ phoneNumber: '+919900009999' })).rejects.toThrow(/DND|opt-out/i);

      // AI analysis update does not remove or overwrite assigned call tags
      const call = await dataSource.getRepository(VoiceCall).save({
        id: 'call-ai',
        phoneNumber: '+919811112222',
        normalizedPhone: '919811112222',
        status: 'completed',
      });
      await tagsService.addCallTag(call.id, { tagId: vipTag.id });
      await dataSource.getRepository(VoiceCall).update(call.id, {
        summary: 'Customer wants Dubai package',
        outcome: 'interested',
      });
      const details = await voiceService.getCallDetails(call.id);
      expect(details.tags.map((t: { id: string }) => t.id)).toEqual([vipTag.id]);
    });
  });

  describe('VoiceCallingController Tag RBAC Metadata', () => {
    it('enforces @RequireRole guards on all tag routes', () => {
      const roleOf = (method: keyof VoiceCallingController) =>
        Reflect.getMetadata(
          REQUIRED_ROLE_KEY,
          Object.getOwnPropertyDescriptor(VoiceCallingController.prototype, method)?.value as object,
        ) as ApiKeyRole | undefined;
      expect(roleOf('listTags')).toBe(ApiKeyRole.VIEWER);
      expect(roleOf('createTag')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('updateTag')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('deleteTag')).toBe(ApiKeyRole.ADMIN);
      expect(roleOf('addCallTag')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('removeCallTag')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('addContactTag')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('removeContactTag')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('addCampaignTag')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('removeCampaignTag')).toBe(ApiKeyRole.OPERATOR);
    });
  });
});
