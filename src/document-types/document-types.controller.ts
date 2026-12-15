import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { DocumentTypesService } from './document-types.service.js';
import { CreateDocumentTypeDto } from './dto/create-document-type.dto.js';
import { ListDocumentTypesQueryDto } from './dto/list-document-types-query.dto.js';
import { UpdateDocumentTypeDto } from './dto/update-document-type.dto.js';

@Controller('document-types')
export class DocumentTypesController {
  constructor(private readonly documentTypesService: DocumentTypesService) {}

  @Post()
  @RequirePermissions('master_data.create')
  createDocumentType(
    @Body() dto: CreateDocumentTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTypesService.createDocumentType(dto, user.id);
  }

  @Get()
  @RequirePermissions('master_data.read')
  listDocumentTypes(@Query() query: ListDocumentTypesQueryDto) {
    return this.documentTypesService.listDocumentTypes(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getDocumentTypeById(@Param('id', ParseUUIDPipe) id: string) {
    return this.documentTypesService.getDocumentTypeById(id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  updateDocumentType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDocumentTypeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTypesService.updateDocumentType(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivateDocumentType(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTypesService.deactivateDocumentType(id, user.id);
  }

  @Patch(':id/reactivate')
  @RequirePermissions('master_data.update')
  reactivateDocumentType(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTypesService.reactivateDocumentType(id, user.id);
  }
}
