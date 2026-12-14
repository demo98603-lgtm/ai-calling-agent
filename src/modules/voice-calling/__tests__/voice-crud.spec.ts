import 'reflect-metadata';
import { BadRequestException, NotFoundException, ValidationPipe } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { GLOBAL_VALIDATION_OPTIONS } from '../../../config/app-validation';
import { CrmContact } from '../../crm/entities/crm-contact.entity';
import { CrmFollowUp } from '../../crm/entities/crm-follow-up.entity';
import { CrmTag } from '../../crm/entities/crm-tag.entity';
import { CrmContactTag } from '../../crm/entities/crm-contact-tag.entity';
import { VoiceCall } from '../entities/voice-call.entity';
import { VoiceCallTranscript } from '../entities/voice-call-transcript.entity';
import { VoiceAgentSettings } from '../entities/voice-agent-settings.entity';
import { VoiceCampaign } from '../entities/voice-campaign.entity';
import { VoiceWebhookLog } from '../entities/voice-webhook-log.entity';
import { VoiceCallTag } from '../entities/voice-call-tag.entity';
import { VoiceCampaignTag } from '../entities/voice-campaign-tag.entity';
import { AddArchivedAtToVoiceCalls1796000000000 } from '../../../database/migrations/1796000000000-AddArchivedAtToVoiceCalls';
import { UpdateVoiceCallMetadataDto, UpdateVoiceCampaignDto } from '../dto/voice-calling-crud.dto';
import { VoiceTagsService } from '../services/voice-tags.service';
import { VoiceCallingService } from '../services/voice-calling.service';
import { VoiceCallingController } from '../voice-calling.controller';
import { ApiKeyRole } from '../../auth/entities/api-key.entity';
import { REQUIRED_ROLE_KEY } from '../../auth/decorators/auth.decorators';

describe('Voice Calling Phase D — Safe CRUD, Archive/Restore, Campaign Edit & Integrity', () => {
  let dataSource: DataSource;
  let tagsService: VoiceTagsService;
  let voiceService: VoiceCallingService;
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_OPTIONS);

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

  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        CrmContact,
        CrmFollowUp,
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
      synchronize: true,
    });
    await dataSource.initialize();

    await dataSource.getRepository(VoiceAgentSettings).save({
      id: 'settings-1',
      agentName: 'Priya',
      activeProvider: 'twilio',
    });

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
      {} as never,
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

  describe('Migration AddArchivedAtToVoiceCalls1796000000000', () => {
    it('adds and rolls back archivedAt idempotently without dropping voice_calls data', async () => {
      await dataSource.getRepository(VoiceCall).save({
        id: 'call-mig-1',
        phoneNumber: '+919800000001',
        status: 'completed',
      });

      const qr = dataSource.createQueryRunner();
      const migration = new AddArchivedAtToVoiceCalls1796000000000();

      await migration.up(qr);
      expect(await qr.hasColumn('voice_calls', 'archivedAt')).toBe(true);

      await migration.down(qr);
      expect(await qr.hasColumn('voice_calls', 'archivedAt')).toBe(false);
      expect(await qr.hasTable('voice_calls')).toBe(true);

      await migration.up(qr);
      expect(await qr.hasColumn('voice_calls', 'archivedAt')).toBe(true);
      await qr.release();

      const row = await dataSource.getRepository(VoiceCall).findOne({ where: { id: 'call-mig-1' } });
      expect(row?.phoneNumber).toBe('+919800000001');
    });
  });

  describe('Call Metadata Editing & DTO Validation', () => {
    it('updates permitted metadata while keeping transcripts, tags, and CRM relations intact', async () => {
      const contact = await dataSource.getRepository(CrmContact).save({
        id: 'c-1',
        whatsappNumber: '+919800000001',
        name: 'Asha',
        optOut: false,
      });
      const followUp = await dataSource.getRepository(CrmFollowUp).save({
        id: 'fu-1',
        contactId: contact.id,
        scheduledAt: new Date('2026-12-20T10:00:00Z'),
        status: 'pending',
      });
      const call = await dataSource.getRepository(VoiceCall).save({
        id: 'call-1',
        phoneNumber: '+919800000001',
        status: 'completed',
        crmContactId: contact.id,
        followUpId: followUp.id,
        durationSeconds: 75,
      });
      await dataSource.getRepository(VoiceCallTranscript).save({
        id: 'tr-1',
        callId: call.id,
        speaker: 'customer',
        text: 'Original customer speech',
      });
      const tag = await tagsService.createTag({ name: 'Dubai' });
      await tagsService.addCallTag(call.id, { tagId: tag.id });

      const dto = (await pipe.transform(
        {
          outcome: 'Interested – requirement identified',
          employeeNotes: 'Prefers 4-star hotel',
          summary: 'Dubai 5D/4N enquiry',
          assignedEmployeeId: 'emp-priya',
        },
        { type: 'body', metatype: UpdateVoiceCallMetadataDto },
      )) as UpdateVoiceCallMetadataDto;

      const updated = await voiceService.updateCallMetadata(call.id, dto);
      expect(updated.call.outcome).toBe('Interested – requirement identified');
      expect(updated.call.employeeNotes).toBe('Prefers 4-star hotel');
      expect(updated.call.summary).toBe('Dubai 5D/4N enquiry');
      expect(updated.call.assignedEmployeeId).toBe('emp-priya');
      expect(updated.call.followUpId).toBe(followUp.id);
      expect(updated.transcripts.map(t => t.text)).toEqual(['Original customer speech']);
      expect(updated.tags.map(t => t.id)).toEqual([tag.id]);

      const storedFu = await dataSource.getRepository(CrmFollowUp).findOne({ where: { id: followUp.id } });
      expect(storedFu?.status).toBe('pending');
    });

    it('rejects invalid outcomes, unknown fields, and protected fields via ValidationPipe', async () => {
      await expect(
        pipe.transform(
          { outcome: 'Arbitrary Made Up Outcome' },
          { type: 'body', metatype: UpdateVoiceCallMetadataDto },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform({ unknownField: 'hack' }, { type: 'body', metatype: UpdateVoiceCallMetadataDto }),
      ).rejects.toThrow(BadRequestException);

      for (const protectedPayload of [
        { id: 'new-id' },
        { providerCallId: 'CA-FAKE' },
        { phoneNumber: '+910000000000' },
        { durationSeconds: 999 },
        { followUpId: 'fu-other' },
        { archivedAt: new Date().toISOString() },
      ]) {
        await expect(
          pipe.transform(protectedPayload, { type: 'body', metatype: UpdateVoiceCallMetadataDto }),
        ).rejects.toThrow(BadRequestException);
      }
    });

    it('throws NotFoundException when updating a missing call', async () => {
      await expect(voiceService.updateCallMetadata('missing-call', { employeeNotes: 'hi' })).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('Call Archive & Restore', () => {
    it('soft-archives and restores calls, excluding archived calls from active lists, overview, and reports', async () => {
      const contact = await dataSource.getRepository(CrmContact).save({
        id: 'c-arch',
        whatsappNumber: '+919800000009',
        name: 'Kiran',
        optOut: true,
      });
      const call = await dataSource.getRepository(VoiceCall).save({
        id: 'call-arch',
        phoneNumber: '+919800000009',
        status: 'completed',
        crmContactId: contact.id,
        durationSeconds: 60,
        createdAt: new Date(),
      });
      await dataSource.getRepository(VoiceCallTranscript).save({
        id: 'tr-arch',
        callId: call.id,
        speaker: 'ai',
        text: 'Namaste!',
      });

      const archived = await voiceService.archiveCall(call.id);
      expect(archived.call.archivedAt).toBeTruthy();
      expect(archived.transcripts).toHaveLength(1);

      // Excluded from default listCalls, overview, and reports
      const defaultList = await voiceService.listCalls({});
      expect(defaultList.items.map(c => c.id)).not.toContain(call.id);

      const overview = await voiceService.getOverviewStats({ range: '7d' });
      expect(overview.totalCalls).toBe(0);

      const report = await voiceService.getReportsSummary({ range: '7d' });
      expect(report.archivePolicy).toBe('excluded');
      expect(report.kpis.totalCalls).toBe(0);

      // Visible when includeArchived=true
      const historyWithArchived = await voiceService.listCalls({ includeArchived: true });
      expect(historyWithArchived.items.map(c => c.id)).toContain(call.id);

      // Restore brings it back without changing DND optOut
      const restored = await voiceService.restoreCall(call.id);
      expect(restored.call.archivedAt).toBeNull();
      const afterRestoreList = await voiceService.listCalls({});
      expect(afterRestoreList.items.map(c => c.id)).toContain(call.id);

      const storedContact = await dataSource.getRepository(CrmContact).findOne({ where: { id: contact.id } });
      expect(storedContact?.optOut).toBe(true);
    });
  });

  describe('Campaign Editing Restrictions & Validation', () => {
    it('edits draft campaigns safely while preserving counters and activityLog', async () => {
      const camp = await dataSource.getRepository(VoiceCampaign).save({
        id: 'camp-draft',
        name: 'Old Name',
        segment: 'all_leads',
        status: 'draft',
        completedCount: 12,
        answeredCount: 8,
        qualifiedCount: 3,
        failedCount: 1,
        activityLog: [{ action: 'Campaign Created', at: '2026-12-01T00:00:00Z' }],
      });

      const dto = (await pipe.transform(
        { name: 'Updated Winter Campaign', segment: 'interested_leads', maxRetries: 4 },
        { type: 'body', metatype: UpdateVoiceCampaignDto },
      )) as UpdateVoiceCampaignDto;
      const updated = await voiceService.updateCampaign(camp.id, dto);
      expect(updated.name).toBe('Updated Winter Campaign');
      expect(updated.segment).toBe('interested_leads');
      expect(updated.maxRetries).toBe(4);
      expect(updated.completedCount).toBe(12);
      expect(updated.answeredCount).toBe(8);
      expect(updated.activityLog?.map(a => a.action)).toEqual(['Campaign Created', 'Campaign Updated']);
    });

    it('blocks editing execution-critical fields on running campaigns and blocks completed campaigns', async () => {
      await dataSource.getRepository(VoiceCampaign).save([
        { id: 'camp-run', name: 'Running', status: 'running', segment: 'all_leads' },
        { id: 'camp-done', name: 'Done', status: 'completed', segment: 'all_leads' },
      ]);

      await expect(voiceService.updateCampaign('camp-run', { segment: 'new_leads' })).rejects.toThrow(
        BadRequestException,
      );
      await expect(voiceService.updateCampaign('camp-done', { name: 'Renamed' })).rejects.toThrow(BadRequestException);

      await expect(
        pipe.transform({ name: 'A', maxRetries: 99 }, { type: 'body', metatype: UpdateVoiceCampaignDto }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Phase C.1 Minor Fix (Explicit Qualified Outcomes) & RBAC', () => {
    it('qualifies only explicit allowlisted interested outcomes, not arbitrary interested* prefixes', async () => {
      await dataSource.getRepository(VoiceCall).save([
        {
          id: 'q-valid',
          phoneNumber: '+919800000101',
          status: 'completed',
          outcome: 'Interested – requirement identified',
          createdAt: new Date('2026-12-10T10:00:00Z'),
        },
        {
          id: 'q-broad-prefix',
          phoneNumber: '+919800000102',
          status: 'completed',
          outcome: 'interested in nothing right now',
          createdAt: new Date('2026-12-10T11:00:00Z'),
        },
      ]);

      const report = await voiceService.getReportsSummary({
        range: 'custom',
        startDate: '2026-12-10',
        endDate: '2026-12-10',
      });
      expect(report.kpis.qualifiedLeads).toBe(1);
    });

    it('enforces @RequireRole(ApiKeyRole.OPERATOR) on all Phase D mutation routes', () => {
      const roleOf = (method: keyof VoiceCallingController) =>
        Reflect.getMetadata(
          REQUIRED_ROLE_KEY,
          Object.getOwnPropertyDescriptor(VoiceCallingController.prototype, method)?.value as object,
        ) as ApiKeyRole | undefined;

      expect(roleOf('updateCallMetadata')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('archiveCall')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('restoreCall')).toBe(ApiKeyRole.OPERATOR);
      expect(roleOf('updateCampaign')).toBe(ApiKeyRole.OPERATOR);
    });
  });
});
