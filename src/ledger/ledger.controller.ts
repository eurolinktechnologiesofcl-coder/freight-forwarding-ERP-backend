import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import { AccountActivityQueryDto } from './dto/account-activity-query.dto.js';
import { GeneralLedgerQueryDto } from './dto/general-ledger-query.dto.js';
import { TrialBalanceQueryDto } from './dto/trial-balance-query.dto.js';
import { LedgerService } from './ledger.service.js';

@Controller('ledger')
export class LedgerController {
  constructor(private readonly ledgerService: LedgerService) {}

  @Get('general-ledger')
  @RequirePermissions('ledger.read')
  getGeneralLedger(@Query() query: GeneralLedgerQueryDto) {
    return this.ledgerService.getGeneralLedger(query);
  }

  @Get('trial-balance')
  @RequirePermissions('ledger.read')
  getTrialBalance(@Query() query: TrialBalanceQueryDto) {
    return this.ledgerService.getTrialBalance(query);
  }

  @Get('accounts/:accountId/activity')
  @RequirePermissions('ledger.read')
  getAccountActivity(
    @Param('accountId', new ParseUUIDPipe()) accountId: string,
    @Query() query: AccountActivityQueryDto,
  ) {
    return this.ledgerService.getAccountActivity(accountId, query);
  }
}
