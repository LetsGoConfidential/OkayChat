import { BadRequestException, Controller, Get, Injectable, Logger, Module, Query, Req, UseGuards } from '@nestjs/common';
import { Prisma, WalletEntryType, WorkspaceRole } from '@okaychat/db';
import { Request } from 'express';
import { AccessGuard, AuthModule } from './auth';
import { DatabaseService } from './database';
import { WorkspaceGuard, WorkspaceModule, WorkspaceRoles, WorkspaceRolesGuard } from './workspaces';
import { RECHARGE_MAX_INR, RECHARGE_MIN_INR, rechargeSettings } from './recharge-math';
import { RATE_CATEGORIES, RateCategory, crossedLowBalance, estimateCostInr, normalizeRateCategory, rateCountryForPhone, roundInr, walletEnforcementEnabled } from './wallet-pricing';

type WalletRequest = Request & { user: { workspaceId: string } };
type Tx = Prisma.TransactionClient;

const ENTRY_PAGE_SIZE = 50;

function toInr(value: Prisma.Decimal | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return typeof value === 'number' ? value : value.toNumber();
}

@Injectable()
export class WalletService {
  private readonly logger = new Logger('WalletService');

  constructor(private db: DatabaseService) {}

  get enforced() { return walletEnforcementEnabled(process.env.WALLET_ENFORCEMENT); }

  private ensure(workspaceId: string, client: Tx | DatabaseService = this.db) {
    return client.wallet.upsert({ where: { workspaceId }, create: { workspaceId }, update: {} });
  }

  async rateCard() {
    const rows = await this.db.rateCard.findMany({ orderBy: [{ country: 'asc' }, { category: 'asc' }] });
    return rows.map(row => ({ category: row.category, country: row.country, priceInr: toInr(row.priceInr), updatedAt: row.updatedAt }));
  }

  /** Looks up the sell rate; recipients outside India fall back to the Indian rate when no INTL row exists. */
  private async rateFor(category: RateCategory, country: string, client: Tx | DatabaseService = this.db) {
    const exact = await client.rateCard.findUnique({ where: { category_country: { category, country } } });
    if (exact) return { priceInr: toInr(exact.priceInr), country, fallback: false };
    const india = country === 'IN' ? null : await client.rateCard.findUnique({ where: { category_country: { category, country: 'IN' } } });
    if (india) return { priceInr: toInr(india.priceInr), country: 'IN', fallback: true };
    return null;
  }

  async summary(workspaceId: string, cursor?: string) {
    const wallet = await this.ensure(workspaceId);
    const entries = await this.db.walletEntry.findMany({
      where: { walletId: wallet.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: ENTRY_PAGE_SIZE + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, type: true, amountInr: true, balanceAfterInr: true, pricingCategory: true, reference: true, note: true, messageId: true, createdAt: true },
    });
    const page = entries.slice(0, ENTRY_PAGE_SIZE);
    return {
      wallet: {
        currency: wallet.currency,
        balanceInr: toInr(wallet.balanceInr),
        lowBalanceThresholdInr: toInr(wallet.lowBalanceThresholdInr),
        lowBalance: toInr(wallet.balanceInr) < toInr(wallet.lowBalanceThresholdInr),
        enforced: this.enforced,
      },
      rateCard: await this.rateCard(),
      recharge: (({ enabled, gstPercent, testMode }) => ({ enabled, gstPercent, testMode, minInr: RECHARGE_MIN_INR, maxInr: RECHARGE_MAX_INR }))(rechargeSettings(process.env)),
      entries: page.map(entry => ({ ...entry, amountInr: toInr(entry.amountInr), balanceAfterInr: toInr(entry.balanceAfterInr) })),
      nextCursor: entries.length > ENTRY_PAGE_SIZE ? page[page.length - 1]?.id ?? null : null,
    };
  }

  /** Estimated cost of sending one template to `recipients` Indian numbers, for previews and launch checks. */
  async estimate(templateCategory: string | null | undefined, recipients: number) {
    const category = normalizeRateCategory(templateCategory) ?? 'MARKETING';
    const rate = await this.rateFor(category, 'IN');
    const ratePerMessageInr = rate?.priceInr ?? 0;
    return { category, ratePerMessageInr, recipients, estimatedCostInr: estimateCostInr(recipients, ratePerMessageInr) };
  }

  /** Throws when the workspace cannot pay for `estimatedCostInr`. Does nothing when enforcement is off. */
  async assertCanSpend(workspaceId: string, estimatedCostInr: number) {
    if (!this.enforced) return;
    const wallet = await this.ensure(workspaceId);
    const balance = toInr(wallet.balanceInr);
    if (balance <= 0) throw new BadRequestException('Your OkayChat wallet balance is empty. Recharge the wallet to send WhatsApp templates.');
    if (estimatedCostInr > balance) throw new BadRequestException(`This send needs about ₹${estimatedCostInr.toFixed(2)} but the wallet has ₹${balance.toFixed(2)}. Recharge the wallet or choose fewer contacts.`);
  }

  async balanceSnapshot(workspaceId: string) {
    const wallet = await this.ensure(workspaceId);
    return { balanceInr: toInr(wallet.balanceInr), enforced: this.enforced };
  }

  /**
   * Charges one delivered message exactly once. The unique messageId on WalletEntry makes repeated or
   * concurrent webhooks for the same message a no-op; the balance may go below zero because Meta has
   * already delivered the message, and further template sends are then blocked by assertCanSpend.
   */
  async chargeDeliveredMessage(input: { messageId: string; workspaceId: string; category: RateCategory; recipientPhone: string | null }) {
    const country = rateCountryForPhone(input.recipientPhone);
    try {
      const result = await this.db.$transaction(async tx => {
        if (await tx.walletEntry.findUnique({ where: { messageId: input.messageId }, select: { id: true } })) return null;
        const rate = await this.rateFor(input.category, country, tx);
        if (!rate) {
          this.logger.warn(`No rate configured for ${input.category}/${country}; message ${input.messageId} not charged`);
          return null;
        }
        const amount = roundInr(rate.priceInr);
        if (amount <= 0) return null;
        const wallet = await this.ensure(input.workspaceId, tx);
        const updated = await tx.wallet.update({ where: { id: wallet.id }, data: { balanceInr: { decrement: amount } } });
        await tx.walletEntry.create({ data: {
          walletId: wallet.id,
          workspaceId: input.workspaceId,
          type: WalletEntryType.MESSAGE_CHARGE,
          amountInr: -amount,
          balanceAfterInr: updated.balanceInr,
          messageId: input.messageId,
          pricingCategory: input.category,
          metadata: { rateCountry: rate.country, recipientCountry: country, rateFallback: rate.fallback },
        } });
        return { before: toInr(wallet.balanceInr), after: toInr(updated.balanceInr), threshold: toInr(updated.lowBalanceThresholdInr) };
      });
      if (result && crossedLowBalance(result.before, result.after, result.threshold)) await this.notifyLowBalance(input.workspaceId, result.after);
      return result;
    } catch (cause) {
      if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === 'P2002') return null;
      throw cause;
    }
  }

  async credit(input: { workspaceId: string; actorId: string; amountInr: number; type: 'RECHARGE' | 'ADJUSTMENT' | 'REFUND'; note: string; reference?: string }) {
    const amount = roundInr(input.amountInr);
    if (!Number.isFinite(amount) || amount === 0) throw new BadRequestException('Enter a non-zero amount');
    if (input.type !== 'ADJUSTMENT' && amount < 0) throw new BadRequestException('Recharges and refunds must be positive');
    const workspace = await this.db.workspace.findUnique({ where: { id: input.workspaceId }, select: { id: true } });
    if (!workspace) throw new BadRequestException('Workspace not found');
    if (input.reference && await this.db.walletEntry.findFirst({ where: { workspaceId: input.workspaceId, reference: input.reference }, select: { id: true } })) {
      throw new BadRequestException('A wallet entry with this payment reference already exists');
    }
    return this.db.$transaction(async tx => {
      const wallet = await this.ensure(input.workspaceId, tx);
      const updated = await tx.wallet.update({ where: { id: wallet.id }, data: { balanceInr: { increment: amount } } });
      const entry = await tx.walletEntry.create({ data: {
        walletId: wallet.id,
        workspaceId: input.workspaceId,
        type: WalletEntryType[input.type],
        amountInr: amount,
        balanceAfterInr: updated.balanceInr,
        note: input.note.trim().slice(0, 200),
        reference: input.reference?.trim().slice(0, 100) || null,
        actorId: input.actorId,
      } });
      await tx.auditEvent.create({ data: { workspaceId: input.workspaceId, actorId: input.actorId, action: `WALLET_${input.type}`, entityType: 'WalletEntry', entityId: entry.id, metadata: { amountInr: amount, reference: entry.reference } } });
      return { entryId: entry.id, balanceInr: toInr(updated.balanceInr) };
    });
  }

  async setRate(category: RateCategory, country: string, priceInr: number) {
    if (!RATE_CATEGORIES.includes(category)) throw new BadRequestException('Unknown rate category');
    const price = roundInr(priceInr);
    const row = await this.db.rateCard.upsert({ where: { category_country: { category, country } }, create: { category, country, priceInr: price }, update: { priceInr: price } });
    return { category: row.category, country: row.country, priceInr: toInr(row.priceInr), updatedAt: row.updatedAt };
  }

  private async notifyLowBalance(workspaceId: string, balanceInr: number) {
    const managers = await this.db.membership.findMany({ where: { workspaceId, role: { in: [WorkspaceRole.OWNER, WorkspaceRole.ADMIN] } }, select: { userId: true } });
    if (!managers.length) return;
    await this.db.notification.createMany({ data: managers.map(member => ({
      workspaceId,
      userId: member.userId,
      type: 'WALLET_LOW_BALANCE',
      title: 'Wallet balance is low',
      body: `Your OkayChat wallet has ₹${balanceInr.toFixed(2)} left. Recharge soon so campaigns and templates keep sending.`,
    })) });
  }
}

@Controller('billing/wallet')
@UseGuards(AccessGuard, WorkspaceGuard, WorkspaceRolesGuard)
@WorkspaceRoles(WorkspaceRole.OWNER, WorkspaceRole.ADMIN)
class WalletController {
  constructor(private wallet: WalletService) {}
  @Get() summary(@Req() request: WalletRequest, @Query('cursor') cursor?: string) { return this.wallet.summary(request.user.workspaceId, cursor); }
}

@Module({ imports: [AuthModule, WorkspaceModule], controllers: [WalletController], providers: [WalletService], exports: [WalletService] })
export class WalletModule {}
