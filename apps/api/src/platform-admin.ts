import { BadRequestException, Body, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Injectable, Module, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Request } from 'express';
import { AccessGuard, AuthModule } from './auth';
import { DatabaseService } from './database';
import { TrimInput } from './input-normalization';
import { isPlatformAdminEmail } from './platform-admin-access';
import { WalletModule, WalletService } from './wallet';
import { RATE_CATEGORIES, RateCategory } from './wallet-pricing';

class WalletCreditDto {
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(-1000000) @Max(1000000) amountInr!: number;
  @IsIn(['RECHARGE', 'ADJUSTMENT', 'REFUND']) type!: 'RECHARGE' | 'ADJUSTMENT' | 'REFUND';
  @TrimInput() @IsString() @MinLength(3) @MaxLength(200) note!: string;
  @IsOptional() @TrimInput() @IsString() @MaxLength(100) reference?: string;
}

class RateUpdateDto {
  @IsNumber({ maxDecimalPlaces: 4 }) @Min(0) @Max(100) priceInr!: number;
  @IsOptional() @Matches(/^[A-Z]{2,4}$/) country?: string;
}

type PlatformAdminRequest = Request & { user: { sub: string } };

@Injectable()
class PlatformAdminGuard implements CanActivate {
  constructor(private db: DatabaseService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<PlatformAdminRequest>();
    const user = await this.db.user.findUnique({ where: { id: request.user.sub }, select: { email: true } });
    if (!user || !isPlatformAdminEmail(user.email)) throw new ForbiddenException('Platform admin access is not enabled for this account');
    return true;
  }
}

@Controller('platform-admin')
@UseGuards(AccessGuard, PlatformAdminGuard)
class PlatformAdminController {
  constructor(private db: DatabaseService, private wallet: WalletService) {}

  @Get('overview')
  async overview(@Req() request: PlatformAdminRequest) {
    const [workspaces, users, contacts, conversations, campaigns, latestWorkspaces] = await Promise.all([
      this.db.workspace.count(),
      this.db.user.count(),
      this.db.contact.count(),
      this.db.conversation.count(),
      this.db.campaign.count(),
      this.db.workspace.findMany({
        orderBy: { createdAt: 'desc' },
        take: 50,
        select: {
          id: true,
          name: true,
          slug: true,
          createdAt: true,
          subscription: { select: { plan: true, status: true } },
          wallet: { select: { balanceInr: true } },
          _count: { select: { memberships: true, contacts: true, campaigns: true } },
        },
      }),
    ]);
    await this.db.platformAdminAuditEvent.create({
      data: { actorId: request.user.sub, action: 'PLATFORM_ADMIN_OVERVIEW_READ', metadata: { workspaceCount: workspaces } },
    });
    return {
      metrics: { workspaces, users, contacts, conversations, campaigns },
      workspaces: latestWorkspaces.map(({ _count, subscription, wallet, ...workspace }) => ({
        ...workspace,
        walletBalanceInr: wallet ? wallet.balanceInr.toNumber() : 0,
        plan: subscription?.plan ?? 'UNKNOWN',
        subscriptionStatus: subscription?.status ?? 'UNKNOWN',
        members: _count.memberships,
        contacts: _count.contacts,
        campaigns: _count.campaigns,
      })),
    };
  }

  /** Manual wallet top-up or correction until online recharge is live. Every change is audited. */
  @Post('wallets/:workspaceId/credit')
  async credit(@Req() request: PlatformAdminRequest, @Param('workspaceId') workspaceId: string, @Body() dto: WalletCreditDto) {
    const result = await this.wallet.credit({ workspaceId, actorId: request.user.sub, amountInr: dto.amountInr, type: dto.type, note: dto.note, reference: dto.reference });
    await this.db.platformAdminAuditEvent.create({ data: { actorId: request.user.sub, action: `PLATFORM_ADMIN_WALLET_${dto.type}`, metadata: { workspaceId, amountInr: dto.amountInr, reference: dto.reference ?? null } } });
    return result;
  }

  @Get('rate-card')
  rateCard() { return this.wallet.rateCard(); }

  @Put('rate-card/:category')
  async setRate(@Req() request: PlatformAdminRequest, @Param('category') rawCategory: string, @Body() dto: RateUpdateDto) {
    const category = rawCategory.toUpperCase() as RateCategory;
    if (!RATE_CATEGORIES.includes(category)) throw new BadRequestException(`Category must be one of ${RATE_CATEGORIES.join(', ')}`);
    const result = await this.wallet.setRate(category, dto.country ?? 'IN', dto.priceInr);
    await this.db.platformAdminAuditEvent.create({ data: { actorId: request.user.sub, action: 'PLATFORM_ADMIN_RATE_UPDATED', metadata: { category, country: result.country, priceInr: result.priceInr } } });
    return result;
  }
}

@Module({ imports: [AuthModule, WalletModule], controllers: [PlatformAdminController], providers: [PlatformAdminGuard] })
export class PlatformAdminModule {}
