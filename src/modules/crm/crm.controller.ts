import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  ForbiddenException,
  UnauthorizedException,
  NotFoundException,
  Optional,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CurrentApiKey, Public, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { BrowserSessionService } from '../auth/browser-session.service';
import {
  extractBrowserSessionCookie,
  formatSessionSetCookie,
  isSecureCookieRequest,
} from '../auth/browser-session.util';
import { checkPublicRateLimit } from '../../common/security/public-rate-limiter';
import { EngineFactory } from '../../engine/engine.factory';
import { CrmContactsService } from './services/crm-contacts.service';
import { TravelPackagesService } from './services/travel-packages.service';
import { CrmQuotationsService } from './services/crm-quotations.service';
import { CrmBookingsService } from './services/crm-bookings.service';
import { CrmFollowUpsService } from './services/crm-follow-ups.service';
import { CrmTeamService } from './services/crm-team.service';
import { CrmDashboardService } from './services/crm-dashboard.service';
import { WhatsAppCloudService } from './services/whatsapp-cloud.service';
import { CrmBookingFormsService } from './services/crm-booking-forms.service';
import { CurrencyExchangeService } from './services/currency-exchange.service';
import { CrmGoogleSheetsService } from './services/crm-google-sheets.service';
import { SqliteBackupService } from '../../database/sqlite-backup.service';
import { LeadFormsService } from './services/lead-forms.service';
import type { CreateLeadFormDto, PublicSubmitDto } from './services/lead-forms.service';
import { CrmNotification } from './entities/crm-notification.entity';
import {
  CreateCrmContactDto,
  UpdateCrmContactDto,
  AddContactActivityDto,
  CreateTravelPackageDto,
  UpdateTravelPackageDto,
  CreateQuotationDto,
  UpdateQuotationDto,
  SendQuotationDto,
  CreateFollowUpDto,
  UpdateFollowUpDto,
  CreateBookingDto,
  UpdateBookingDto,
  RecordPaymentDto,
  CreateTeamMemberDto,
  UpdateTeamMemberDto,
  TeamLoginDto,
  UpdateMyProfileDto,
  UpdateWhatsAppCloudConfigDto,
  CreateWhatsAppAccountDto,
  UpdateWhatsAppAccountDto,
  CreateBookingFormDto,
  SubmitBookingFormDto,
  WebsiteEnquiryDto,
} from './dto/crm.dto';

@ApiTags('crm')
@Controller('crm')
export class CrmController {
  constructor(
    private readonly contactsService: CrmContactsService,
    private readonly packagesService: TravelPackagesService,
    private readonly quotationsService: CrmQuotationsService,
    private readonly bookingsService: CrmBookingsService,
    private readonly followUpsService: CrmFollowUpsService,
    private readonly teamService: CrmTeamService,
    private readonly dashboardService: CrmDashboardService,
    private readonly whatsappCloudService: WhatsAppCloudService,
    private readonly bookingFormsService: CrmBookingFormsService,
    private readonly leadFormsService: LeadFormsService,
    @InjectRepository(CrmNotification, 'data')
    private readonly notifRepo: Repository<CrmNotification>,
    @Optional()
    private readonly browserSessionService?: BrowserSessionService,
    @Optional()
    private readonly engineFactory?: EngineFactory,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    private readonly currencyExchangeService?: CurrencyExchangeService,
    @Optional()
    @Inject(forwardRef(() => CrmGoogleSheetsService))
    private readonly googleSheetsService?: CrmGoogleSheetsService,
    @Optional()
    private readonly sqliteBackupService?: SqliteBackupService,
  ) {}

  // ==================== DASHBOARD & ANALYTICS ====================

  @Get('dashboard')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Get live CRM dashboard & analytics metrics' })
  async getDashboard(
    @Query('preset') preset?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('accountId') accountId?: string,
    @Query('sessionId') sessionId?: string,
  ) {
    return this.dashboardService.getDashboardData(preset || 'last_30_days', startDate, endDate, accountId, sessionId);
  }

  @Get('search')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Global CRM search across contacts, packages, quotations, bookings' })
  async globalSearch(@Query('q') q: string) {
    const query = (q || '').trim();
    if (!query) return { contacts: [], packages: [], quotations: [], bookings: [] };
    const [contacts, packages, quotations, bookings] = await Promise.all([
      this.contactsService.list({ search: query, take: 5 }),
      this.packagesService.list({ search: query, take: 5 }),
      this.quotationsService.list({ search: query, take: 5 }),
      this.bookingsService.list({ search: query, take: 5 }),
    ]);
    return {
      contacts: contacts.items,
      packages: packages.items,
      quotations: quotations.items,
      bookings: bookings.items,
    };
  }

  // ==================== NOTIFICATIONS ====================

  @Get('notifications')
  @RequireRole(ApiKeyRole.VIEWER)
  async listNotifications() {
    const items = await this.notifRepo.find({ order: { createdAt: 'DESC' }, take: 30 });
    const unreadCount = await this.notifRepo.count({ where: { isRead: false } });
    return { items, unreadCount };
  }

  @Put('notifications/:id/read')
  @RequireRole(ApiKeyRole.VIEWER)
  async markNotificationRead(@Param('id') id: string) {
    await this.notifRepo.update({ id }, { isRead: true });
    return { success: true };
  }

  @Put('notifications/read-all')
  @RequireRole(ApiKeyRole.VIEWER)
  async markAllNotificationsRead() {
    await this.notifRepo.update({ isRead: false }, { isRead: true });
    return { success: true };
  }

  // ==================== CONTACTS & LEADS ====================

  @Get('contacts')
  @RequireRole(ApiKeyRole.VIEWER)
  async listContacts(
    @CurrentApiKey() apiKey: ApiKey | undefined,
    @Query('leadStatus') leadStatus?: string,
    @Query('search') search?: string,
    @Query('destination') destination?: string,
    @Query('assignedAgentId') assignedAgentId?: string,
    @Query('originAccountId') originAccountId?: string,
    @Query('sessionId') sessionId?: string,
    @Query('travelDate') travelDate?: string,
    @Query('minBudget') minBudget?: string,
    @Query('maxBudget') maxBudget?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    let effectiveAgentId = assignedAgentId;
    if (apiKey && apiKey.role !== ApiKeyRole.ADMIN) {
      const member = await this.teamService.findByApiKeyId(apiKey.id);
      if (member && member.role === 'sales_agent') {
        // Enforce strict agent scoping: sales agent can ONLY view their own assigned leads
        effectiveAgentId = member.id;
      }
    }
    return this.contactsService.list({
      leadStatus,
      search,
      destination,
      assignedAgentId: effectiveAgentId,
      originAccountId,
      sessionId,
      travelDate,
      minBudget: minBudget ? Number(minBudget) : undefined,
      maxBudget: maxBudget ? Number(maxBudget) : undefined,
      take: take ? parseInt(take, 10) : 50,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  @Get('contacts/export/csv')
  @RequireRole(ApiKeyRole.ADMIN)
  async exportContactsCsv(@Query('leadStatus') leadStatus?: string, @Res() res?: Response) {
    const csv = await this.contactsService.exportCsv({ leadStatus });
    res?.setHeader('Content-Type', 'text/csv');
    res?.setHeader('Content-Disposition', 'attachment; filename="onetravela-contacts.csv"');
    res?.send(csv);
  }

  @Post('contacts/import')
  @RequireRole(ApiKeyRole.ADMIN)
  async importContacts(@Body('contacts') contacts: Array<Partial<CreateCrmContactDto>>) {
    return this.contactsService.importContacts(contacts || []);
  }

  @Get('contacts/:id')
  @RequireRole(ApiKeyRole.VIEWER)
  async getContact(@Param('id') id: string, @CurrentApiKey() apiKey: ApiKey | undefined) {
    const contact = await this.contactsService.findById(id);
    if (!contact) return null;
    if (apiKey && apiKey.role !== ApiKeyRole.ADMIN) {
      const member = await this.teamService.findByApiKeyId(apiKey.id);
      if (member && member.role === 'sales_agent' && contact.assignedAgentId && contact.assignedAgentId !== member.id) {
        throw new ForbiddenException('You do not have permission to view contacts assigned to another agent');
      }
    }
    const activities = await this.contactsService.getActivities(id);
    return { contact, activities };
  }

  @Post('contacts')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createContact(@Body() dto: CreateCrmContactDto, @CurrentApiKey() apiKey: ApiKey | undefined) {
    // If created by a sales agent, automatically assign to themselves if not specified
    if (apiKey && apiKey.role !== ApiKeyRole.ADMIN) {
      const member = await this.teamService.findByApiKeyId(apiKey.id);
      if (member && member.role === 'sales_agent' && !dto.assignedAgentId) {
        dto.assignedAgentId = member.id;
      }
    }
    return this.contactsService.create(dto);
  }

  @Put('contacts/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateContact(@Param('id') id: string, @Body() dto: UpdateCrmContactDto, @CurrentApiKey() apiKey: ApiKey | undefined) {
    if (apiKey && apiKey.role !== ApiKeyRole.ADMIN) {
      const member = await this.teamService.findByApiKeyId(apiKey.id);
      if (member && member.role === 'sales_agent') {
        const contact = await this.contactsService.findById(id);
        if (contact && contact.assignedAgentId && contact.assignedAgentId !== member.id) {
          throw new ForbiddenException('You do not have permission to edit contacts assigned to another agent');
        }
      }
    }
    return this.contactsService.update(id, dto);
  }

  @Delete('contacts/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  async deleteContact(@Param('id') id: string) {
    await this.contactsService.softDelete(id);
    return { success: true };
  }

  @Post('contacts/:id/activities')
  @RequireRole(ApiKeyRole.OPERATOR)
  async addContactActivity(@Param('id') id: string, @Body() dto: AddContactActivityDto) {
    return this.contactsService.logActivity(id, dto.type, dto.description, dto.performedById);
  }

  // ==================== TRAVEL PACKAGES ====================

  @Get('packages')
  @RequireRole(ApiKeyRole.VIEWER)
  async listPackages(
    @Query('category') category?: string,
    @Query('search') search?: string,
    @Query('destination') destination?: string,
    @Query('activeOnly') activeOnly?: string,
    @Query('maxBudget') maxBudget?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.packagesService.list({
      category,
      search,
      destination,
      activeOnly: activeOnly === 'true',
      maxBudget: maxBudget ? Number(maxBudget) : undefined,
      take: take ? parseInt(take, 10) : 50,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  @Get('packages/:id')
  @RequireRole(ApiKeyRole.VIEWER)
  async getPackage(@Param('id') id: string, @Query('trackView') trackView?: string) {
    return this.packagesService.findById(id, trackView === 'true');
  }

  @Post('packages/bulk-action')
  @ApiOperation({ summary: 'Bulk activate, deactivate, or delete travel packages' })
  bulkPackagesAction(@Body() body: { ids: string[]; action: 'activate' | 'deactivate' | 'delete' }) {
    return this.packagesService.bulkAction(body?.ids || [], body?.action || 'activate');
  }

  @Post('packages/import-csv')
  @ApiOperation({ summary: 'Bulk import travel packages from CSV' })
  importPackagesCsv(@Body() body: { csv: string }) {
    return this.packagesService.importFromCsv(body?.csv || '');
  }

  @Post('packages')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createPackage(@Body() dto: CreateTravelPackageDto) {
    return this.packagesService.create(dto);
  }

  @Put('packages/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updatePackage(@Param('id') id: string, @Body() dto: Partial<UpdateTravelPackageDto>) {
    return this.packagesService.update(id, dto);
  }

  @Post('packages/:id/duplicate')
  @RequireRole(ApiKeyRole.OPERATOR)
  async duplicatePackage(@Param('id') id: string) {
    return this.packagesService.duplicate(id);
  }

  @Delete('packages/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async deletePackage(@Param('id') id: string) {
    await this.packagesService.softDelete(id);
    return { success: true };
  }

  // ==================== QUOTATIONS ====================

  @Get('quotations')
  @RequireRole(ApiKeyRole.VIEWER)
  async listQuotations(
    @Query('status') status?: string,
    @Query('contactId') contactId?: string,
    @Query('accountId') accountId?: string,
    @Query('sessionId') sessionId?: string,
    @Query('search') search?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.quotationsService.list({
      status,
      contactId,
      whatsappAccountId: accountId,
      sessionId,
      search,
      take: take ? parseInt(take, 10) : 50,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  @Get('quotations/:id')
  @RequireRole(ApiKeyRole.VIEWER)
  async getQuotation(@Param('id') id: string) {
    return this.quotationsService.findById(id);
  }

  @Get('quotations/:id/preview')
  @RequireRole(ApiKeyRole.VIEWER)
  async previewQuotation(@Param('id') id: string, @Res() res: Response) {
    const quote = await this.quotationsService.findById(id);
    res.setHeader('Content-Type', 'text/html');
    res.send(this.quotationsService.renderHtml(quote));
  }

  @Post('quotations')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createQuotation(@Body() dto: CreateQuotationDto) {
    return this.quotationsService.create(dto);
  }

  @Put('quotations/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateQuotation(@Param('id') id: string, @Body() dto: UpdateQuotationDto) {
    return this.quotationsService.update(id, dto);
  }

  @Post('quotations/:id/send')
  @RequireRole(ApiKeyRole.OPERATOR)
  async sendQuotation(@Param('id') id: string, @Body() dto: SendQuotationDto) {
    return this.quotationsService.sendViaWhatsApp(id, dto.sessionId, dto.message);
  }

  // ==================== FOLLOW-UPS & CALLS ====================

  @Get('follow-ups')
  @RequireRole(ApiKeyRole.VIEWER)
  async listFollowUps(
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('contactId') contactId?: string,
    @Query('accountId') accountId?: string,
    @Query('sessionId') sessionId?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.followUpsService.list({
      status,
      type,
      contactId,
      whatsappAccountId: accountId,
      sessionId,
      take: take ? parseInt(take, 10) : 50,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  @Post('follow-ups')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createFollowUp(@Body() dto: CreateFollowUpDto) {
    return this.followUpsService.create(dto);
  }

  @Put('follow-ups/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateFollowUp(@Param('id') id: string, @Body() dto: UpdateFollowUpDto) {
    return this.followUpsService.update(id, dto);
  }

  @Delete('follow-ups/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async deleteFollowUp(@Param('id') id: string) {
    await this.followUpsService.delete(id);
    return { success: true };
  }

  // ==================== BOOKINGS & PAYMENTS ====================

  @Get('bookings')
  @RequireRole(ApiKeyRole.VIEWER)
  async listBookings(
    @CurrentApiKey() apiKey: ApiKey | undefined,
    @Query('bookingStatus') bookingStatus?: string,
    @Query('paymentStatus') paymentStatus?: string,
    @Query('contactId') contactId?: string,
    @Query('accountId') accountId?: string,
    @Query('sessionId') sessionId?: string,
    @Query('search') search?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    let assignedAgentId: string | undefined;
    if (apiKey && apiKey.role !== ApiKeyRole.ADMIN) {
      const member = await this.teamService.findByApiKeyId(apiKey.id);
      if (member && member.role === 'sales_agent') {
        assignedAgentId = member.id;
      }
    }
    return this.bookingsService.list({
      bookingStatus,
      paymentStatus,
      contactId,
      assignedAgentId,
      whatsappAccountId: accountId,
      sessionId,
      search,
      take: take ? parseInt(take, 10) : 50,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  @Get('bookings/:id')
  @RequireRole(ApiKeyRole.VIEWER)
  async getBooking(@Param('id') id: string, @CurrentApiKey() apiKey: ApiKey | undefined) {
    const result = await this.bookingsService.findById(id);
    if (!result || !result.booking) throw new NotFoundException('Booking not found');
    if (apiKey && apiKey.role !== ApiKeyRole.ADMIN) {
      const member = await this.teamService.findByApiKeyId(apiKey.id);
      if (
        member &&
        member.role === 'sales_agent' &&
        result.booking.assignedAgentId &&
        result.booking.assignedAgentId !== member.id
      ) {
        throw new ForbiddenException('You do not have permission to view bookings assigned to another agent');
      }
    }
    return result;
  }

  @Post('bookings')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createBooking(@Body() dto: CreateBookingDto) {
    return this.bookingsService.create(dto);
  }

  @Put('bookings/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateBooking(@Param('id') id: string, @Body() dto: UpdateBookingDto) {
    return this.bookingsService.update(id, dto);
  }

  @Post('bookings/:id/payments')
  @RequireRole(ApiKeyRole.OPERATOR)
  async recordPayment(@Param('id') id: string, @Body() dto: RecordPaymentDto) {
    return this.bookingsService.recordPayment(id, dto);
  }

  // ==================== TEAM MANAGEMENT ====================

  @Post('team/login')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Team member email & password login (sets HttpOnly browser session cookie)' })
  async teamLogin(
    @Body() dto: TeamLoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!this.browserSessionService) {
      throw new UnauthorizedException('Session service unavailable');
    }
    const clientIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || '127.0.0.1';
    checkPublicRateLimit(`login:${clientIp}`, 10, 60 * 1000);
    const loginRes = await this.teamService.loginWithEmailPassword(dto.email, dto.password, dto.mfaCode, clientIp);

    if (loginRes.mfaRequired) {
      return {
        mfaRequired: true,
        memberId: loginRes.memberId,
        message: 'Two-Factor Authentication code required',
      };
    }

    const { apiKey, member } = loginRes;
    if (!apiKey) {
      throw new UnauthorizedException('Unable to establish session key');
    }

    const priorToken = extractBrowserSessionCookie(req.headers?.cookie);
    if (priorToken) {
      await this.browserSessionService.revokeByToken(priorToken);
    }
    const { token, ttlMs } = await this.browserSessionService.createSession(apiKey);
    const trustedProxies = this.configService?.get<string[]>('security.trustedProxies') ?? [];
    const secureOverride = this.configService?.get<boolean | undefined>('auth.dashboardSessionCookieSecure');
    const secure = isSecureCookieRequest(req, trustedProxies, secureOverride);
    res.setHeader('Set-Cookie', formatSessionSetCookie(token, Math.floor(ttlMs / 1000), secure));
    res.setHeader('Cache-Control', 'no-store');
    return {
      valid: true,
      role: apiKey.role,
      engineType: this.engineFactory?.getCurrentEngine(),
      scoped: (apiKey.allowedSessions?.length ?? 0) > 0,
      apiKeyId: apiKey.id,
      member,
    };
  }

  @Get('team/me/mfa/setup')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Generate TOTP secret and QR URI for Two-Factor Authentication' })
  async setupMyMfa(@CurrentApiKey() apiKey: ApiKey | undefined) {
    if (!apiKey) throw new UnauthorizedException('Session is required');
    const member = await this.teamService.findByApiKeyId(apiKey.id);
    if (!member) throw new NotFoundException('Team member not found');
    return this.teamService.setupMfa(member.id);
  }

  @Post('team/me/mfa/enable')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Verify and enable Two-Factor Authentication' })
  async enableMyMfa(
    @CurrentApiKey() apiKey: ApiKey | undefined,
    @Body('secret') secret: string,
    @Body('code') code: string,
  ) {
    if (!apiKey) throw new UnauthorizedException('Session is required');
    const member = await this.teamService.findByApiKeyId(apiKey.id);
    if (!member) throw new NotFoundException('Team member not found');
    return this.teamService.verifyAndEnableMfa(member.id, secret, code);
  }

  @Post('team/me/mfa/disable')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Disable Two-Factor Authentication' })
  async disableMyMfa(
    @CurrentApiKey() apiKey: ApiKey | undefined,
    @Body('currentPassword') currentPassword: string,
    @Body('code') code: string,
  ) {
    if (!apiKey) throw new UnauthorizedException('Session is required');
    const member = await this.teamService.findByApiKeyId(apiKey.id);
    if (!member) throw new NotFoundException('Team member not found');
    return this.teamService.disableMfa(member.id, currentPassword, code);
  }

  @Get('team/me')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Get current logged-in user profile and page permissions' })
  async getMyProfile(@CurrentApiKey() apiKey: ApiKey | undefined) {
    if (!apiKey) throw new UnauthorizedException('Session is required');
    return this.teamService.getMyProfile(apiKey);
  }

  @Put('team/me')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Update current logged-in user profile, avatar, or password' })
  async updateMyProfile(@CurrentApiKey() apiKey: ApiKey | undefined, @Body() dto: UpdateMyProfileDto) {
    if (!apiKey) throw new UnauthorizedException('Session is required');
    return this.teamService.updateMyProfile(apiKey, dto);
  }

  @Get('team')
  @RequireRole(ApiKeyRole.VIEWER)
  async listTeam() {
    return this.teamService.list();
  }

  @Post('team')
  @RequireRole(ApiKeyRole.ADMIN)
  async createTeamMember(@Body() dto: CreateTeamMemberDto) {
    return this.teamService.create(dto);
  }

  @Put('team/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  async updateTeamMember(@Param('id') id: string, @Body() dto: UpdateTeamMemberDto) {
    return this.teamService.update(id, dto);
  }

  @Post('team/:id/login-key')
  @RequireRole(ApiKeyRole.ADMIN)
  async generateTeamLoginKey(@Param('id') id: string) {
    return this.teamService.generateLoginKey(id);
  }

  @Delete('team/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  async deleteTeamMember(@Param('id') id: string) {
    await this.teamService.delete(id);
    return { success: true };
  }

  @Post('admin/backups/create')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Super Admin: Trigger an on-demand encrypted snapshot backup of the SQLite database' })
  async createDatabaseBackup() {
    return this.sqliteBackupService?.createBackupSafe() ?? { success: false, message: 'Backup service unavailable' };
  }

  // ==================== WHATSAPP ACCOUNTS (MULTI-ACCOUNT) ====================

  @Get('whatsapp-accounts')
  @RequireRole(ApiKeyRole.VIEWER)
  async listWhatsAppAccounts() {
    return this.whatsappCloudService.listAccounts();
  }

  @Get('whatsapp-accounts/:id')
  @RequireRole(ApiKeyRole.VIEWER)
  async getWhatsAppAccount(@Param('id') id: string) {
    return this.whatsappCloudService.getMaskedAccountById(id);
  }

  @Post('whatsapp-accounts')
  @RequireRole(ApiKeyRole.ADMIN)
  async createWhatsAppAccount(@Body() dto: CreateWhatsAppAccountDto) {
    return this.whatsappCloudService.createAccount(dto);
  }

  @Put('whatsapp-accounts/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  async updateWhatsAppAccount(@Param('id') id: string, @Body() dto: UpdateWhatsAppAccountDto) {
    return this.whatsappCloudService.updateAccount(id, dto);
  }

  @Delete('whatsapp-accounts/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  async deleteWhatsAppAccount(@Param('id') id: string) {
    return this.whatsappCloudService.deleteAccount(id);
  }

  @Post('whatsapp-accounts/:id/test')
  @RequireRole(ApiKeyRole.ADMIN)
  async testWhatsAppAccount(@Param('id') id: string) {
    return this.whatsappCloudService.testConnection(id);
  }

  @Post('whatsapp-accounts/:id/connect')
  @RequireRole(ApiKeyRole.ADMIN)
  async connectWhatsAppAccount(@Param('id') id: string) {
    return this.whatsappCloudService.connectAccount(id);
  }

  @Post('whatsapp-accounts/:id/disconnect')
  @RequireRole(ApiKeyRole.ADMIN)
  async disconnectWhatsAppAccount(@Param('id') id: string) {
    return this.whatsappCloudService.disconnectAccount(id);
  }

  @Post('whatsapp-accounts/:id/set-default')
  @RequireRole(ApiKeyRole.ADMIN)
  async setDefaultWhatsAppAccount(@Param('id') id: string) {
    return this.whatsappCloudService.setDefaultAccount(id);
  }

  // ==================== WHATSAPP CLOUD API SETTINGS & WEBHOOK ====================

  @Get('whatsapp-cloud/config')
  @RequireRole(ApiKeyRole.ADMIN)
  async getWhatsAppCloudConfig() {
    return this.whatsappCloudService.getMaskedConfig();
  }

  @Put('whatsapp-cloud/config')
  @RequireRole(ApiKeyRole.ADMIN)
  async updateWhatsAppCloudConfig(@Body() dto: UpdateWhatsAppCloudConfigDto) {
    return this.whatsappCloudService.updateConfig(dto);
  }

  @Post('whatsapp-cloud/test')
  @RequireRole(ApiKeyRole.ADMIN)
  async testWhatsAppCloudConnection() {
    return this.whatsappCloudService.testConnection();
  }

  // ==================== GOOGLE SHEETS LIVE INTEGRATION ====================

  @Post('google-sheets/test')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Test Google Sheets connection' })
  async testGoogleSheetsConnection(@Body() body: { webhookUrl?: string }) {
    if (!this.googleSheetsService) return { ok: false, status: 'unavailable', message: 'Google Sheets service is unavailable' };
    return this.googleSheetsService.testConnection(body?.webhookUrl);
  }

  @Post('google-sheets/sync-all')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Bulk sync all existing CRM leads and bookings to Google Sheets' })
  async syncAllGoogleSheets() {
    if (!this.googleSheetsService) return { ok: false, message: 'Google Sheets service is unavailable', leadsCount: 0, bookingsCount: 0 };
    return this.googleSheetsService.syncAllData();
  }

  @Get('google-sheets/script-template')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Get ready-to-paste Google Apps Script template for Google Sheets integration' })
  async getGoogleSheetsScriptTemplate() {
    if (!this.googleSheetsService) return { script: '' };
    return { script: this.googleSheetsService.getAppsScriptTemplate() };
  }

  @Public()
  @Get('whatsapp-cloud/webhook')
  async verifyWhatsAppCloudWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ) {
    const result = await this.whatsappCloudService.verifyWebhook(mode, token, challenge);
    if (result === null) {
      throw new ForbiddenException('Invalid webhook verify token');
    }
    res.status(200).send(result);
  }

  @Public()
  @Post('whatsapp-cloud/webhook')
  @HttpCode(HttpStatus.OK)
  async receiveWhatsAppCloudWebhook(@Body() payload: Record<string, unknown>) {
    return this.whatsappCloudService.handleInboundWebhook(payload);
  }

  // ==================== CUSTOMER BOOKING CONFIRMATION FORMS ====================

  @Get('ad-forms')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'List all active reusable booking form links generated for Ads & Campaigns' })
  async getAdFormLinks(@Req() req: Request) {
    const inferredBase =
      (req.headers.origin ? String(req.headers.origin) : undefined) ||
      `${req.protocol}://${req.get('host')}`;
    return this.bookingFormsService.getAdFormLinks(inferredBase);
  }

  @Post('ad-forms/generate')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Generate or get existing reusable booking form link for a travel package for Ads' })
  async generateAdFormLink(
    @Body() dto: { packageId: string; utmCampaign?: string; baseUrl?: string },
    @Req() req: Request,
  ) {
    const inferredBase =
      dto.baseUrl ||
      (req.headers.origin ? String(req.headers.origin) : undefined) ||
      `${req.protocol}://${req.get('host')}`;
    return this.bookingFormsService.getOrCreateAdFormLink(dto.packageId, dto.utmCampaign, inferredBase);
  }

  @Post('booking-forms')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Generate a unique booking form link and optionally send on WhatsApp' })
  async createBookingForm(@Body() dto: CreateBookingFormDto, @Req() req: Request) {
    const inferredBase =
      dto.baseUrl ||
      (req.headers.origin ? String(req.headers.origin) : undefined) ||
      `${req.protocol}://${req.get('host')}`;
    return this.bookingFormsService.createBookingForm({ ...dto, baseUrl: inferredBase });
  }

  @Post('bookings/direct-from-chat')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Save a CRM booking directly from WhatsApp chat/Inbox without a form link' })
  async createDirectBookingFromChat(@Body() dto: Record<string, any>) {
    return this.bookingFormsService.createDirectBookingFromChat({
      sessionId: dto.sessionId,
      chatId: dto.chatId,
      contactId: dto.contactId,
      packageId: dto.packageId,
      fullName: dto.fullName,
      email: dto.email,
      city: dto.city,
      travelStartDate: dto.travelStartDate,
      returnDate: dto.returnDate,
      adults: dto.adults !== undefined ? Number(dto.adults) : undefined,
      children: dto.children !== undefined ? Number(dto.children) : undefined,
      childrenAges: dto.childrenAges,
      rooms: dto.rooms !== undefined ? Number(dto.rooms) : undefined,
      hotelCategory: dto.hotelCategory,
      mealPlan: dto.mealPlan,
      flightRequired: typeof dto.flightRequired === 'boolean' ? dto.flightRequired : undefined,
      visaRequired: typeof dto.visaRequired === 'boolean' ? dto.visaRequired : undefined,
      specialRequests: dto.specialRequests,
      sendWhatsApp: dto.sendWhatsApp !== false,
      sourceLabel: dto.sourceLabel || 'WhatsApp Inbox',
    });
  }

  @Public()
  @Get('public/booking-form/:token')
  @ApiOperation({ summary: 'Public endpoint to fetch prefilled customer booking form by token' })
  async getPublicBookingForm(@Param('token') token: string) {
    return this.bookingFormsService.getPublicForm(token);
  }

  @Public()
  @Post('public/booking-form/:token/submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Public endpoint to submit customer booking form and create CRM booking' })
  async submitPublicBookingForm(
    @Param('token') token: string,
    @Body() dto: SubmitBookingFormDto,
    @Req() req: Request,
  ) {
    const ipAddress =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      (req as any).ip ||
      '127.0.0.1';
    checkPublicRateLimit(`booking-form:${ipAddress}`, 15, 60 * 1000);
    return this.bookingFormsService.submitPublicForm(token, dto);
  }

  @Public()
  @Post('public/website-enquiry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Public endpoint for website forms & ads to create/update contacts in CRM' })
  async submitWebsiteEnquiry(@Body() dto: WebsiteEnquiryDto, @Req() req: Request) {
    const ipAddress =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      (req as any).ip ||
      '127.0.0.1';
    checkPublicRateLimit(`enquiry:${ipAddress}`, 15, 60 * 1000);
    return this.bookingFormsService.submitWebsiteEnquiry(dto, { ipAddress });
  }

  // ==================== MULTI-CURRENCY & EXCHANGE RATES ====================

  @Get('currencies/settings')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Get multi-currency & exchange-rate provider settings' })
  async getCurrencySettings() {
    return this.currencyExchangeService?.getPublicSettings();
  }

  @Put('currencies/settings')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Update multi-currency & exchange-rate provider settings' })
  async updateCurrencySettings(
    @Body()
    dto: {
      baseCurrency?: string;
      supportedCurrencies?: string[];
      provider?: string;
      apiKey?: string;
      cacheTtlMinutes?: number;
      autoRefreshEnabled?: boolean;
      fallbackToLastKnownRate?: boolean;
      showBaseInrAlongsideForeign?: boolean;
    },
  ) {
    return this.currencyExchangeService?.updateSettings(dto);
  }

  @Get('currencies/rates')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'List cached exchange rates (base INR)' })
  async listCurrencyRates() {
    return this.currencyExchangeService?.listRates() || [];
  }

  @Post('currencies/refresh')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh exchange rates from configured provider' })
  async refreshCurrencyRates() {
    return this.currencyExchangeService?.refreshRates();
  }

  @Get('currencies/logs')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'List recent currency conversion audit logs' })
  async listCurrencyLogs(@Query('limit') limit?: string) {
    const parsed = limit ? Math.min(200, Math.max(1, parseInt(limit, 10) || 50)) : 50;
    return this.currencyExchangeService?.listConversionLogs(parsed) || [];
  }

  @Get('currencies/convert')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Convert an INR amount to target currency using live/cached rates' })
  async convertCurrency(
    @Query('amount') amount: string,
    @Query('to') to: string,
    @Query('contactId') contactId?: string,
  ) {
    const num = Number(amount) || 0;
    return this.currencyExchangeService?.convertFromInr(num, to || 'INR', {
      contactId,
      source: 'manual',
      log: true,
    });
  }

  // ==================== LEAD FORMS (WhatsApp Enquiry + Ad Landing Pages) ====================

  @Get('lead-forms')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'List all lead forms' })
  async listLeadForms(
    @Query('status') status?: string,
    @Query('formType') formType?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.leadFormsService.listForms({
      status: status as any,
      formType: formType as any,
      take: take ? parseInt(take, 10) : 50,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  @Get('lead-forms/analytics')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Get lead form submission analytics' })
  async getLeadFormAnalytics(
    @Query('formId') formId?: string,
    @Query('leadSource') leadSource?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.leadFormsService.getAnalytics({ formId, leadSource, startDate, endDate });
  }

  @Get('lead-forms/submissions')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'List lead form submissions' })
  async listLeadFormSubmissions(
    @Query('formId') formId?: string,
    @Query('contactId') contactId?: string,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.leadFormsService.listSubmissions({
      formId,
      contactId,
      take: take ? parseInt(take, 10) : 50,
      skip: skip ? parseInt(skip, 10) : 0,
    });
  }

  @Get('lead-forms/:id')
  @RequireRole(ApiKeyRole.VIEWER)
  @ApiOperation({ summary: 'Get a lead form by ID' })
  async getLeadForm(@Param('id') id: string) {
    return this.leadFormsService.findById(id);
  }

  @Post('lead-forms')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Create a new lead form' })
  async createLeadForm(@Body() dto: CreateLeadFormDto) {
    return this.leadFormsService.createForm(dto);
  }

  @Put('lead-forms/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Update a lead form' })
  async updateLeadForm(@Param('id') id: string, @Body() dto: Partial<CreateLeadFormDto>) {
    return this.leadFormsService.updateForm(id, dto);
  }

  @Post('lead-forms/:id/publish')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish a lead form (make public)' })
  async publishLeadForm(@Param('id') id: string) {
    return this.leadFormsService.publishForm(id);
  }

  @Post('lead-forms/:id/unpublish')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unpublish a lead form (back to draft)' })
  async unpublishLeadForm(@Param('id') id: string) {
    return this.leadFormsService.unpublishForm(id);
  }

  @Post('lead-forms/:id/duplicate')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Duplicate a lead form' })
  async duplicateLeadForm(@Param('id') id: string) {
    return this.leadFormsService.duplicateForm(id);
  }

  @Delete('lead-forms/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Archive (soft-delete) a lead form' })
  async deleteLeadForm(@Param('id') id: string) {
    await this.leadFormsService.deleteForm(id);
    return { success: true };
  }

  // ==================== PUBLIC LEAD FORM ENDPOINTS (no auth) ====================

  @Public()
  @Get('public/travel-enquiry/:slug')
  @ApiOperation({ summary: 'Public: Get lead form config for rendering (tracks view)' })
  async getPublicLeadForm(@Param('slug') slug: string) {
    return this.leadFormsService.getPublicForm(slug);
  }

  @Public()
  @Post('public/travel-enquiry/:slug/submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Public: Submit travel enquiry form → saves to existing CRM Contacts' })
  async submitPublicLeadForm(
    @Param('slug') slug: string,
    @Body() dto: PublicSubmitDto,
    @Req() req: Request,
  ) {
    const ipAddress =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket?.remoteAddress ||
      '127.0.0.1';
    checkPublicRateLimit(`lead-form:${ipAddress}`, 15, 60 * 1000);
    const leadSource = this.inferLeadSourceFromRequest(req, dto);
    return this.leadFormsService.submitPublicForm(slug, dto, { ipAddress, leadSource });
  }

  private inferLeadSourceFromRequest(req: Request, dto: PublicSubmitDto): string {
    if (dto.fbclid) return 'facebook_ads';
    if (dto.gclid) return 'google_ads';
    if (dto.utmSource) {
      const src = String(dto.utmSource).toLowerCase();
      if (src.includes('facebook') || src.includes('fb') || src.includes('instagram')) return 'facebook_ads';
      if (src.includes('google')) return 'google_ads';
      if (src.includes('whatsapp')) return 'whatsapp_ai';
      return src;
    }
    const ref = req.headers['referer'] || '';
    if (String(ref).includes('facebook')) return 'facebook_ads';
    if (String(ref).includes('google')) return 'google_ads';
    return 'website';
  }
}
