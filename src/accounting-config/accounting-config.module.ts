import { Module } from '@nestjs/common';
import { AccountingConfigController } from './accounting-config.controller.js';
import { AccountingConfigService } from './accounting-config.service.js';

@Module({
  controllers: [AccountingConfigController],
  providers: [AccountingConfigService],
  exports: [AccountingConfigService],
})
export class AccountingConfigModule {}
