import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { CustomersService } from './customers.service.js';
import { CreateCustomerDto } from './dto/create-customer.dto.js';
import { HoldCustomerCreditDto } from './dto/hold-customer-credit.dto.js';
import { ListCustomersQueryDto } from './dto/list-customers-query.dto.js';
import { UpdateCustomerDto } from './dto/update-customer.dto.js';
import { UpsertCustomerCreditProfileDto } from './dto/upsert-customer-credit-profile.dto.js';

@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Post()
  @RequirePermissions('customers.create')
  createCustomer(
    @Body() dto: CreateCustomerDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersService.createCustomer(dto, user.id);
  }

  @Get()
  @RequirePermissions('customers.read')
  listCustomers(@Query() query: ListCustomersQueryDto) {
    return this.customersService.listCustomers(query);
  }

  @Get('sales-persons')
  @RequirePermissions('customers.read')
  listSalesPersons() {
    return this.customersService.listSalesPersons();
  }

  @Get(':id')
  @RequirePermissions('customers.read')
  getCustomerById(@Param('id', ParseUUIDPipe) id: string) {
    return this.customersService.getCustomerById(id);
  }

  @Patch(':id')
  @RequirePermissions('customers.update')
  updateCustomer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersService.updateCustomer(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('customers.deactivate')
  deactivateCustomer(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersService.deactivateCustomer(id, user.id);
  }

  @Patch(':id/reactivate')
  @RequirePermissions('customers.update')
  reactivateCustomer(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersService.reactivateCustomer(id, user.id);
  }

  @Get(':id/credit-profile')
  @RequirePermissions('customer_credit.read')
  getCustomerCreditProfile(@Param('id', ParseUUIDPipe) id: string) {
    return this.customersService.getCustomerCreditProfile(id);
  }

  @Put(':id/credit-profile')
  @RequirePermissions('customer_credit.limit_update')
  upsertCustomerCreditProfile(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpsertCustomerCreditProfileDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersService.upsertCustomerCreditProfile(id, dto, user.id);
  }

  @Patch(':id/credit-profile/hold')
  @RequirePermissions('customer_credit.hold')
  holdCustomerCredit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HoldCustomerCreditDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersService.holdCustomerCredit(id, dto, user.id);
  }

  @Patch(':id/credit-profile/release')
  @RequirePermissions('customer_credit.release')
  releaseCustomerCredit(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.customersService.releaseCustomerCredit(id, user.id);
  }
}
