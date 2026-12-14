import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import * as crypto from 'crypto';
import { CrmTag } from '../../crm/entities/crm-tag.entity';
import { CrmContactTag } from '../../crm/entities/crm-contact-tag.entity';
import { CrmContact } from '../../crm/entities/crm-contact.entity';
import { VoiceCallTag } from '../entities/voice-call-tag.entity';
import { VoiceCall } from '../entities/voice-call.entity';
import { VoiceCampaignTag } from '../entities/voice-campaign-tag.entity';
import { VoiceCampaign } from '../entities/voice-campaign.entity';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const RESERVED_DND_SLUGS = new Set(['dnd', 'opt-out', 'optout', 'do-not-disturb', 'donotdisturb']);

export interface TagSummaryDto {
  id: string;
  name: string;
  slug: string;
  color: string;
}

@Injectable()
export class VoiceTagsService {
  constructor(
    @InjectRepository(CrmTag, 'data') private readonly tagRepo: Repository<CrmTag>,
    @InjectRepository(CrmContactTag, 'data') private readonly contactTagRepo: Repository<CrmContactTag>,
    @InjectRepository(VoiceCallTag, 'data') private readonly callTagRepo: Repository<VoiceCallTag>,
    @InjectRepository(VoiceCampaignTag, 'data') private readonly campaignTagRepo: Repository<VoiceCampaignTag>,
    @InjectRepository(CrmContact, 'data') private readonly contactRepo: Repository<CrmContact>,
    @InjectRepository(VoiceCall, 'data') private readonly callRepo: Repository<VoiceCall>,
    @InjectRepository(VoiceCampaign, 'data') private readonly campaignRepo: Repository<VoiceCampaign>,
  ) {}

  normalizeTagName(rawName: unknown): string {
    if (typeof rawName !== 'string') {
      throw new BadRequestException('Tag name must be a string.');
    }
    const clean = rawName.trim().replace(/\s+/g, ' ');
    if (!clean) {
      throw new BadRequestException('Tag name cannot be empty.');
    }
    if (clean.length < 2 || clean.length > 40) {
      throw new BadRequestException('Tag name must be between 2 and 40 characters.');
    }
    return clean;
  }

  normalizeSlug(name: string): string {
    const slug = name
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    if (!slug) {
      throw new BadRequestException('Tag name must contain letters or numbers.');
    }
    if (RESERVED_DND_SLUGS.has(slug)) {
      throw new BadRequestException(
        'DND and Opt-out are managed separately via CrmContact.optOut and cannot be created as ordinary tags.',
      );
    }
    return slug;
  }

  normalizeColor(rawColor: unknown): string {
    if (rawColor === undefined || rawColor === null || rawColor === '') {
      return '#2563eb';
    }
    if (typeof rawColor !== 'string' || !HEX_COLOR_RE.test(rawColor.trim())) {
      throw new BadRequestException('Tag color must be a valid 6-digit hex color (e.g. #2563eb).');
    }
    return rawColor.trim().toLowerCase();
  }

  private toSummary(tag: CrmTag): TagSummaryDto {
    return {
      id: tag.id,
      name: tag.name,
      slug: tag.slug,
      color: tag.color,
    };
  }

  async listTags(): Promise<CrmTag[]> {
    return this.tagRepo.find({
      order: { createdAt: 'DESC', name: 'ASC' },
    });
  }

  async createTag(input: { name: string; color?: string }): Promise<CrmTag> {
    const name = this.normalizeTagName(input?.name);
    const slug = this.normalizeSlug(name);
    const color = this.normalizeColor(input?.color);

    const existing = await this.tagRepo.findOne({ where: { slug } });
    if (existing) {
      throw new ConflictException(`Tag "${existing.name}" already exists.`);
    }

    const tag = this.tagRepo.create({
      id: crypto.randomUUID(),
      name,
      slug,
      color,
    });
    return this.tagRepo.save(tag);
  }

  async updateTag(id: string, input: { name?: string; color?: string }): Promise<CrmTag> {
    const tag = await this.tagRepo.findOne({ where: { id } });
    if (!tag) throw new NotFoundException('Tag not found.');

    if (input.name !== undefined) {
      const name = this.normalizeTagName(input.name);
      const slug = this.normalizeSlug(name);
      const conflict = await this.tagRepo.findOne({ where: { slug } });
      if (conflict && conflict.id !== id) {
        throw new ConflictException(`Tag "${conflict.name}" already exists.`);
      }
      tag.name = name;
      tag.slug = slug;
    }

    if (input.color !== undefined) {
      tag.color = this.normalizeColor(input.color);
    }

    return this.tagRepo.save(tag);
  }

  async deleteTag(id: string): Promise<{ ok: true }> {
    const tag = await this.tagRepo.findOne({ where: { id } });
    if (!tag) throw new NotFoundException('Tag not found.');

    // Clean explicit join rows before deleting tag (safe across SQLite FK pragma states)
    await this.contactTagRepo.delete({ tagId: id });
    await this.callTagRepo.delete({ tagId: id });
    await this.campaignTagRepo.delete({ tagId: id });
    await this.tagRepo.delete({ id });
    return { ok: true };
  }

  private async resolveOrCreateTag(input: { tagId?: string; name?: string; color?: string }): Promise<CrmTag> {
    if (input.tagId) {
      const tag = await this.tagRepo.findOne({ where: { id: input.tagId.trim() } });
      if (!tag) throw new NotFoundException('Tag not found.');
      return tag;
    }
    const name = this.normalizeTagName(input.name);
    const slug = this.normalizeSlug(name);
    const existing = await this.tagRepo.findOne({ where: { slug } });
    if (existing) return existing;
    return this.createTag({ name, color: input.color });
  }

  async getContactTags(contactId: string): Promise<TagSummaryDto[]> {
    const map = await this.getTagsForContacts([contactId]);
    return map.get(contactId) || [];
  }

  async addContactTag(
    contactId: string,
    input: { tagId?: string; name?: string; color?: string },
  ): Promise<TagSummaryDto[]> {
    const contact = await this.contactRepo.findOne({ where: { id: contactId } });
    if (!contact) throw new NotFoundException('CRM contact not found.');
    const tag = await this.resolveOrCreateTag(input);
    const existing = await this.contactTagRepo.findOne({ where: { tagId: tag.id, contactId } });
    if (!existing) {
      await this.contactTagRepo.save(
        this.contactTagRepo.create({
          id: crypto.randomUUID(),
          tagId: tag.id,
          contactId,
        }),
      );
    }
    return this.getContactTags(contactId);
  }

  async removeContactTag(contactId: string, tagId: string): Promise<TagSummaryDto[]> {
    await this.contactTagRepo.delete({ contactId, tagId });
    return this.getContactTags(contactId);
  }

  async getCallTags(callId: string): Promise<TagSummaryDto[]> {
    const map = await this.getTagsForCalls([callId]);
    return map.get(callId) || [];
  }

  async addCallTag(callId: string, input: { tagId?: string; name?: string; color?: string }): Promise<TagSummaryDto[]> {
    const call = await this.callRepo.findOne({ where: { id: callId } });
    if (!call) throw new NotFoundException('Voice call not found.');
    const tag = await this.resolveOrCreateTag(input);
    const existing = await this.callTagRepo.findOne({ where: { tagId: tag.id, callId } });
    if (!existing) {
      await this.callTagRepo.save(
        this.callTagRepo.create({
          id: crypto.randomUUID(),
          tagId: tag.id,
          callId,
        }),
      );
    }
    return this.getCallTags(callId);
  }

  async removeCallTag(callId: string, tagId: string): Promise<TagSummaryDto[]> {
    await this.callTagRepo.delete({ callId, tagId });
    return this.getCallTags(callId);
  }

  async getCampaignTags(campaignId: string): Promise<TagSummaryDto[]> {
    const map = await this.getTagsForCampaigns([campaignId]);
    return map.get(campaignId) || [];
  }

  async addCampaignTag(
    campaignId: string,
    input: { tagId?: string; name?: string; color?: string },
  ): Promise<TagSummaryDto[]> {
    const campaign = await this.campaignRepo.findOne({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException('Campaign not found.');
    const tag = await this.resolveOrCreateTag(input);
    const existing = await this.campaignTagRepo.findOne({ where: { tagId: tag.id, campaignId } });
    if (!existing) {
      await this.campaignTagRepo.save(
        this.campaignTagRepo.create({
          id: crypto.randomUUID(),
          tagId: tag.id,
          campaignId,
        }),
      );
    }
    return this.getCampaignTags(campaignId);
  }

  async removeCampaignTag(campaignId: string, tagId: string): Promise<TagSummaryDto[]> {
    await this.campaignTagRepo.delete({ campaignId, tagId });
    return this.getCampaignTags(campaignId);
  }

  async getTagsForContacts(contactIds: string[]): Promise<Map<string, TagSummaryDto[]>> {
    const clean = Array.from(new Set(contactIds.filter(Boolean)));
    const result = new Map<string, TagSummaryDto[]>();
    if (clean.length === 0) return result;
    const rows = await this.contactTagRepo.find({
      where: { contactId: In(clean) },
      relations: { tag: true },
    });
    for (const row of rows) {
      if (!row.tag) continue;
      const list = result.get(row.contactId) || [];
      list.push(this.toSummary(row.tag));
      result.set(row.contactId, list);
    }
    return result;
  }

  async getTagsForCalls(callIds: string[]): Promise<Map<string, TagSummaryDto[]>> {
    const clean = Array.from(new Set(callIds.filter(Boolean)));
    const result = new Map<string, TagSummaryDto[]>();
    if (clean.length === 0) return result;
    const rows = await this.callTagRepo.find({
      where: { callId: In(clean) },
      relations: { tag: true },
    });
    for (const row of rows) {
      if (!row.tag) continue;
      const list = result.get(row.callId) || [];
      list.push(this.toSummary(row.tag));
      result.set(row.callId, list);
    }
    return result;
  }

  async getTagsForCampaigns(campaignIds: string[]): Promise<Map<string, TagSummaryDto[]>> {
    const clean = Array.from(new Set(campaignIds.filter(Boolean)));
    const result = new Map<string, TagSummaryDto[]>();
    if (clean.length === 0) return result;
    const rows = await this.campaignTagRepo.find({
      where: { campaignId: In(clean) },
      relations: { tag: true },
    });
    for (const row of rows) {
      if (!row.tag) continue;
      const list = result.get(row.campaignId) || [];
      list.push(this.toSummary(row.tag));
      result.set(row.campaignId, list);
    }
    return result;
  }
}
