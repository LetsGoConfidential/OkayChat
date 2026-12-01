import { BadGatewayException, Body, ConflictException, Controller, Get, Injectable, Logger, Module, Post, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { WorkspaceRole } from '@okaychat/db';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Request } from 'express';
import { AccessGuard, AuthModule } from './auth';
import { DatabaseService } from './database';
import { embeddedSignupSettings, generateRegistrationPin, metaErrorMessage } from './embedded-signup-config';
import { MessagingModule, TokenEncryptionService } from './messaging';
import { WorkspaceGuard, WorkspaceModule, WorkspaceRoles, WorkspaceRolesGuard } from './workspaces';

type TenantRequest = Request & { user: { sub: string; workspaceId: string } };

class EmbeddedSignupCompleteDto {
  @IsString() @MinLength(10) @MaxLength(4096) code!: string;
  @IsString() @Matches(/^\d{5,30}$/, { message: 'wabaId must be the numeric WhatsApp Business Account ID' }) wabaId!: string;
  @IsString() @Matches(/^\d{5,30}$/, { message: 'phoneNumberId must be the numeric phone number ID' }) phoneNumberId!: string;
}

type GraphOptions = { method?: 'GET' | 'POST'; token?: string; query?: Record<string, string>; body?: Record<string, unknown> };
type PhoneNumber = { id: string; display_phone_number?: string; verified_name?: string };

const CHANNEL_SELECT = { id: true, provider: true, phoneNumberId: true, businessAccountId: true, displayPhoneNumber: true, verifiedName: true, onboardingMethod: true, status: true, createdAt: true } as const;

@Injectable()
export class EmbeddedSignupService {
  private readonly logger = new Logger('EmbeddedSignup');

  constructor(private db: DatabaseService, private tokens: TokenEncryptionService) {}

  private get settings() { return embeddedSignupSettings(process.env); }

  /** Public values the browser needs to launch the flow. Never includes the app secret. */
  config() {
    const { enabled, appId, configId, solutionId, graphApiVersion } = this.settings;
    return { enabled, appId: enabled ? appId : null, configId: enabled ? configId : null, solutionId: enabled ? solutionId : null, graphApiVersion };
  }

  private async graph<T>(path: string, failure: string, options: GraphOptions = {}): Promise<T> {
    const url = new URL(`https://graph.facebook.com/${this.settings.graphApiVersion}/${path}`);
    for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method ?? 'GET',
        headers: { ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new BadGatewayException(`${failure}: Meta could not be reached. Try again in a minute.`);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      this.logger.warn(`${failure} (${path.split('?')[0]}): HTTP ${response.status}`);
      throw new BadGatewayException(`${failure}: ${metaErrorMessage(body, 'Meta rejected the request')}`);
    }
    return body as T;
  }

  /**
   * Finishes onboarding after the customer completes Embedded Signup in the browser:
   * exchanges the one-time code for a business token, checks the number belongs to the WABA,
   * subscribes OkayChat to the WABA's webhooks, registers the number for Cloud API (unless the
   * BSP partner does that), and saves the encrypted token on the workspace's channel.
   */
  async complete(workspaceId: string, actorId: string, dto: EmbeddedSignupCompleteDto) {
    const settings = this.settings;
    if (!settings.enabled) throw new ServiceUnavailableException('WhatsApp signup is not set up on this OkayChat server yet. Ask the OkayChat team to add the Meta app settings.');

    const existing = await this.db.channel.findUnique({ where: { phoneNumberId: dto.phoneNumberId }, select: { id: true, workspaceId: true } });
    if (existing && existing.workspaceId !== workspaceId) throw new ConflictException('This WhatsApp number is already connected to another OkayChat workspace');

    const exchange = await this.graph<{ access_token?: string }>('oauth/access_token', 'Could not finish WhatsApp signup', {
      query: { client_id: settings.appId!, client_secret: process.env.META_APP_SECRET!.trim(), code: dto.code },
    });
    const accessToken = exchange.access_token;
    if (!accessToken) throw new BadGatewayException('Could not finish WhatsApp signup: Meta did not return an access token. Please start the signup again.');

    const numbers = await this.graph<{ data?: PhoneNumber[] }>(`${dto.wabaId}/phone_numbers`, 'Could not read the WhatsApp number', { token: accessToken, query: { fields: 'id,display_phone_number,verified_name' } });
    const phone = numbers.data?.find(item => item.id === dto.phoneNumberId);
    if (!phone) throw new BadGatewayException('The selected phone number was not found in this WhatsApp Business Account. Please start the signup again.');

    await this.graph(`${dto.wabaId}/subscribed_apps`, 'Could not subscribe OkayChat to WhatsApp messages', { method: 'POST', token: accessToken });

    let status = 'CONNECTED';
    let warning: string | null = null;
    let encryptedPin: string | null = null;
    if (settings.registerPhone) {
      const pin = generateRegistrationPin();
      try {
        await this.graph(`${dto.phoneNumberId}/register`, 'Could not activate the number for WhatsApp Cloud API', { method: 'POST', token: accessToken, body: { messaging_product: 'whatsapp', pin } });
        encryptedPin = this.tokens.encrypt(pin);
      } catch (cause) {
        status = 'PENDING_REGISTRATION';
        warning = cause instanceof Error ? cause.message : 'The number could not be activated yet';
      }
    }

    const data = {
      businessAccountId: dto.wabaId,
      displayPhoneNumber: phone.display_phone_number?.trim() || dto.phoneNumberId,
      verifiedName: phone.verified_name?.trim() || null,
      encryptedAccessToken: this.tokens.encrypt(accessToken),
      onboardingMethod: 'EMBEDDED_SIGNUP',
      status,
      ...(encryptedPin ? { encryptedRegistrationPin: encryptedPin } : {}),
    };
    const channel = await this.db.$transaction(async tx => {
      const saved = existing
        ? await tx.channel.update({ where: { id: existing.id }, data, select: CHANNEL_SELECT })
        : await tx.channel.create({ data: { workspaceId, phoneNumberId: dto.phoneNumberId, ...data }, select: CHANNEL_SELECT });
      await tx.auditEvent.create({ data: { workspaceId, actorId, action: existing ? 'WHATSAPP_CHANNEL_RECONNECTED' : 'WHATSAPP_CHANNEL_CONNECTED', entityType: 'Channel', entityId: saved.id, metadata: { phoneNumberId: dto.phoneNumberId, wabaId: dto.wabaId, method: 'EMBEDDED_SIGNUP', status, solutionId: settings.solutionId } } });
      return saved;
    });
    return { channel, warning };
  }
}

@Controller('channels/whatsapp/embedded-signup')
@UseGuards(AccessGuard, WorkspaceGuard, WorkspaceRolesGuard)
@WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
class EmbeddedSignupController {
  constructor(private signup: EmbeddedSignupService) {}
  @Get('config') config() { return this.signup.config(); }
  @Post('complete') complete(@Req() request: TenantRequest, @Body() dto: EmbeddedSignupCompleteDto) { return this.signup.complete(request.user.workspaceId, request.user.sub, dto); }
}

@Module({ imports: [AuthModule, WorkspaceModule, MessagingModule], controllers: [EmbeddedSignupController], providers: [EmbeddedSignupService] })
export class EmbeddedSignupModule {}
