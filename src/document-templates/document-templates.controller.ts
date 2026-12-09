import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../auth/decorators/require-permissions.decorator.js';
import type { AuthenticatedUser } from '../auth/strategies/jwt.strategy.js';
import { DocumentTemplatesService } from './document-templates.service.js';
import { CreateDocumentTemplateDto } from './dto/create-document-template.dto.js';
import { ListDocumentTemplatesQueryDto } from './dto/list-document-templates-query.dto.js';
import { UpdateDocumentTemplateDto } from './dto/update-document-template.dto.js';

@Controller('document-templates')
export class DocumentTemplatesController {
  constructor(
    private readonly documentTemplatesService: DocumentTemplatesService,
  ) {}

  @Get()
  @RequirePermissions('master_data.read')
  list(@Query() query: ListDocumentTemplatesQueryDto) {
    return this.documentTemplatesService.list(query);
  }

  @Get(':id')
  @RequirePermissions('master_data.read')
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.documentTemplatesService.getById(id);
  }

  @Post()
  @RequirePermissions('master_data.create')
  create(
    @Body() dto: CreateDocumentTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTemplatesService.create(dto, user.id);
  }

  @Patch(':id')
  @RequirePermissions('master_data.update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDocumentTemplateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTemplatesService.update(id, dto, user.id);
  }

  @Patch(':id/deactivate')
  @RequirePermissions('master_data.deactivate')
  deactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTemplatesService.deactivate(id, user.id);
  }

  @Patch(':id/reactivate')
  @RequirePermissions('master_data.update')
  reactivate(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTemplatesService.reactivate(id, user.id);
  }

  @Post(':id/render/:jobId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('documents.create')
  renderForJob(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('jobId', ParseUUIDPipe) jobId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.documentTemplatesService.renderForJob(id, jobId, user.id);
  }
}
