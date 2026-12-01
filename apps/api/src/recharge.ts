import { BadGatewayException, BadRequestException, Body, Controller, Get, Headers, HttpCode, Injectable, Logger, Module, NotFoundException, Param, Post, Req, ServiceUnavailableException, UnauthorizedException, UseGuards } from '@nestjs/common';
import { WalletEntryType, WalletRechargeStatus, WorkspaceRole } from '@okaychat/db';
import { IsNumber, IsString, Matches, MaxLength } from 'class-validator';
import { randomBytes } from 'node:crypto';
import { Request } from 'express';
import { AccessGuard, AuthModule } from './auth';
import { DatabaseService } from './database';
import { isValidCheckoutSignature, isValidWebhookSignature, rechargeAmountError, rechargeBreakdown, rechargeSettings } from './recharge-math';
import { WorkspaceGuard, WorkspaceModule, WorkspaceRoles, WorkspaceRolesGuard } from './workspaces';

type TenantRequest = Request & { user: { sub: string; workspaceId: string } };
type RawBodyRequest = Request & { rawBody?: Buffer };

class CreateRechargeDto {
  @IsNumber({ maxDecimalPlaces: 2 }) amountInr!: number;
}

class VerifyRechargeDto {
  @IsString() @Matches(/^order_[A-Za-z0-9]+$/) @MaxLength(64) razorpayOrderId!: string;
  @IsString() @Matches(/^pay_[A-Za-z0-9]+$/) @MaxLength(64) razorpayPaymentId!: string;
  @IsString() @Matches(/^[0-9a-f]{64}$/i) razorpaySignature!: string;
}

type RazorpayPayment = { id: string; order_id?: string | null; amount: number; currency: string; status: string; error_description?: string | null };

const RECENT_RECHARGES = 20;
const toNumber = (value: { toNumber(): number } | null) => value ? value.toNumber() : 0;

@Injectable()
export class RechargeService {
  private readonly logger = new Logger('WalletRecharge');

  constructor(private db: DatabaseService) {}

  private get settings() { return rechargeSettings(process.env); }

  private async razorpay<T>(path: string, failure: string, init: { method?: 'GET' | 'POST'; body?: Record<string, unknown> } = {}): Promise<T> {
    const { keyId, keySecret } = this.settings;
    if (!keyId || !keySecret) throw new ServiceUnavailableException('Online recharge is not set up yet. Contact OkayChat support to add money to your wallet.');
    let response: Response;
    try {
      response = await fetch(`https://api.razorpay.com/v1/${path}`, {
        method: init.method ?? 'GET',
        headers: { Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new BadGatewayException(`${failure}: the payment service could not be reached. Try again in a minute.`);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const description = (body as { error?: { description?: string } }).error?.description;
      this.logger.warn(`${failure} (${path.split('/')[0]}): HTTP ${response.status}`);
      throw new BadGatewayException(`${failure}${description ? `: ${description.slice(0, 200)}` : ''}`);
    }
    return body as T;
  }

  async list(workspaceId: string) {
    const rows = await this.db.walletRecharge.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: RECENT_RECHARGES, select: { id: true, status: true, amountInr: true, gstInr: true, totalInr: true, providerPaymentId: true, failureReason: true, paidAt: true, createdAt: true } });
    return rows.map(row => ({ ...row, amountInr: toNumber(row.amountInr), gstInr: toNumber(row.gstInr), totalInr: toNumber(row.totalInr) }));
  }

  /** Creates a Razorpay order for wallet credit plus GST; the browser opens Checkout with it. */
  async create(workspaceId: string, userId: string, amountInr: number) {
    const settings = this.settings;
    if (!settings.enabled) throw new ServiceUnavailableException('Online recharge is not set up yet. Contact OkayChat support to add money to your wallet.');
    const invalid = rechargeAmountError(amountInr);
    if (invalid) throw new BadRequestException(invalid);
    const breakdown = rechargeBreakdown(amountInr, settings.gstPercent);
    const receipt = `okc_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
    const order = await this.razorpay<{ id: string; amount: number; currency: string }>('orders', 'Could not start the recharge', {
      method: 'POST',
      body: { amount: breakdown.totalPaise, currency: 'INR', receipt, notes: { workspaceId, purpose: 'okaychat_wallet_recharge', walletCreditInr: breakdown.amountInr.toFixed(2) } },
    });
    const recharge = await this.db.walletRecharge.create({ data: { workspaceId, createdById: userId, amountInr: breakdown.amountInr, gstInr: breakdown.gstInr, totalInr: breakdown.totalInr, providerOrderId: order.id } });
    return {
      rechargeId: recharge.id,
      orderId: order.id,
      keyId: settings.keyId,
      currency: 'INR',
      amountPaise: breakdown.totalPaise,
      amountInr: breakdown.amountInr,
      gstInr: breakdown.gstInr,
      totalInr: breakdown.totalInr,
      gstPercent: settings.gstPercent,
      testMode: settings.testMode,
    };
  }

  /** Called by the browser after Checkout succeeds. Credits the wallet only after Razorpay confirms the captured amount. */
  async verify(workspaceId: string, rechargeId: string, dto: VerifyRechargeDto) {
    const recharge = await this.db.walletRecharge.findFirst({ where: { id: rechargeId, workspaceId } });
    if (!recharge) throw new NotFoundException('Recharge not found');
    if (recharge.providerOrderId !== dto.razorpayOrderId) throw new BadRequestException('This payment does not belong to this recharge');
    if (recharge.status === WalletRechargeStatus.PAID) return this.result(recharge.id);
    if (!isValidCheckoutSignature(dto.razorpayOrderId, dto.razorpayPaymentId, dto.razorpaySignature, this.settings.keySecret ?? '')) {
      throw new BadRequestException('Payment could not be verified. If money was deducted, it will be added automatically or refunded by Razorpay.');
    }
    let payment = await this.razorpay<RazorpayPayment>(`payments/${encodeURIComponent(dto.razorpayPaymentId)}`, 'Could not confirm the payment');
    const totalPaise = Math.round(toNumber(recharge.totalInr) * 100);
    if (payment.order_id !== recharge.providerOrderId || payment.amount !== totalPaise || payment.currency !== 'INR') throw new BadRequestException('The payment amount does not match this recharge');
    if (payment.status === 'authorized') {
      payment = await this.razorpay<RazorpayPayment>(`payments/${encodeURIComponent(payment.id)}/capture`, 'Could not complete the payment', { method: 'POST', body: { amount: totalPaise, currency: 'INR' } });
    }
    if (payment.status !== 'captured') throw new BadRequestException('The payment is not complete yet. Your wallet will update as soon as Razorpay confirms it.');
    await this.markPaid(recharge.id, payment.id);
    return this.result(recharge.id);
  }

  /** Razorpay webhook: the source of truth when the browser closes before verify runs. */
  async webhook(rawBody: Buffer | undefined, signature: string | undefined, eventBody: unknown) {
    const secret = this.settings.webhookSecret;
    if (!secret) throw new ServiceUnavailableException('Razorpay webhook secret is not configured');
    if (!rawBody || !signature || !isValidWebhookSignature(rawBody, signature, secret)) throw new UnauthorizedException('Invalid Razorpay signature');
    const event = eventBody as { event?: string; payload?: { payment?: { entity?: RazorpayPayment } } };
    const payment = event.payload?.payment?.entity;
    if (!payment?.order_id) return { received: true };
    const recharge = await this.db.walletRecharge.findUnique({ where: { providerOrderId: payment.order_id } });
    if (!recharge) return { received: true };
    if (event.event === 'payment.captured' || event.event === 'order.paid') {
      if (payment.amount !== Math.round(toNumber(recharge.totalInr) * 100) || payment.currency !== 'INR') {
        this.logger.error(`Recharge ${recharge.id}: webhook amount ${payment.amount} ${payment.currency} does not match the order`);
        return { received: true };
      }
      await this.markPaid(recharge.id, payment.id);
    } else if (event.event === 'payment.failed') {
      await this.db.walletRecharge.updateMany({ where: { id: recharge.id, status: WalletRechargeStatus.CREATED }, data: { status: WalletRechargeStatus.FAILED, failureReason: payment.error_description?.slice(0, 200) ?? 'Payment failed' } });
    }
    return { received: true };
  }

  /**
   * Credits the wallet exactly once per recharge. The status-guarded update makes the browser
   * verify call and the webhook safe to run in any order or at the same time. A FAILED attempt can
   * still be paid later, because Razorpay allows another payment attempt on the same order.
   */
  private async markPaid(rechargeId: string, paymentId: string) {
    await this.db.$transaction(async tx => {
      const claimed = await tx.walletRecharge.updateMany({
        where: { id: rechargeId, status: { in: [WalletRechargeStatus.CREATED, WalletRechargeStatus.FAILED] } },
        data: { status: WalletRechargeStatus.PAID, providerPaymentId: paymentId, paidAt: new Date(), failureReason: null },
      });
      if (claimed.count === 0) return;
      const recharge = await tx.walletRecharge.findUniqueOrThrow({ where: { id: rechargeId } });
      const wallet = await tx.wallet.upsert({ where: { workspaceId: recharge.workspaceId }, create: { workspaceId: recharge.workspaceId }, update: {} });
      const updated = await tx.wallet.update({ where: { id: wallet.id }, data: { balanceInr: { increment: recharge.amountInr } } });
      const entry = await tx.walletEntry.create({ data: {
        walletId: wallet.id,
        workspaceId: recharge.workspaceId,
        type: WalletEntryType.RECHARGE,
        amountInr: recharge.amountInr,
        balanceAfterInr: updated.balanceInr,
        reference: paymentId,
        note: 'Online recharge (Razorpay)',
        actorId: recharge.createdById,
        metadata: { rechargeId, orderId: recharge.providerOrderId, gstInr: toNumber(recharge.gstInr), totalPaidInr: toNumber(recharge.totalInr) },
      } });
      await tx.walletRecharge.update({ where: { id: rechargeId }, data: { walletEntryId: entry.id } });
      await tx.auditEvent.create({ data: { workspaceId: recharge.workspaceId, actorId: recharge.createdById, action: 'WALLET_RECHARGE_PAID', entityType: 'WalletRecharge', entityId: rechargeId, metadata: { paymentId, amountInr: toNumber(recharge.amountInr), totalInr: toNumber(recharge.totalInr) } } });
    });
  }

  private async result(rechargeId: string) {
    const recharge = await this.db.walletRecharge.findUniqueOrThrow({ where: { id: rechargeId }, select: { id: true, status: true, amountInr: true, workspaceId: true } });
    const wallet = await this.db.wallet.findUnique({ where: { workspaceId: recharge.workspaceId }, select: { balanceInr: true } });
    return { rechargeId: recharge.id, status: recharge.status, creditedInr: toNumber(recharge.amountInr), balanceInr: toNumber(wallet?.balanceInr ?? null) };
  }
}

@Controller('billing/wallet/recharges')
@UseGuards(AccessGuard, WorkspaceGuard, WorkspaceRolesGuard)
@WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
class RechargeController {
  constructor(private recharges: RechargeService) {}
  @Get() list(@Req() request: TenantRequest) { return this.recharges.list(request.user.workspaceId); }
  @Post() create(@Req() request: TenantRequest, @Body() dto: CreateRechargeDto) { return this.recharges.create(request.user.workspaceId, request.user.sub, dto.amountInr); }
  @Post(':id/verify') @HttpCode(200) verify(@Req() request: TenantRequest, @Param('id') id: string, @Body() dto: VerifyRechargeDto) { return this.recharges.verify(request.user.workspaceId, id, dto); }
}

@Controller('webhooks/razorpay')
class RazorpayWebhookController {
  constructor(private recharges: RechargeService) {}
  @Post() @HttpCode(200) receive(@Req() request: RawBodyRequest, @Headers('x-razorpay-signature') signature: string | undefined, @Body() body: unknown) {
    return this.recharges.webhook(request.rawBody, signature, body);
  }
}

@Module({ imports: [AuthModule, WorkspaceModule], controllers: [RechargeController, RazorpayWebhookController], providers: [RechargeService] })
export class RechargeModule {}
