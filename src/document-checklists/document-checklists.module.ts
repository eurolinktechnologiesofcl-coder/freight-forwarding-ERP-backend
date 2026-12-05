import { Module } from '@nestjs/common';
import {
  DocumentChecklistRulesController,
  JobDocumentChecklistsController,
} from './document-checklists.controller.js';
import { DocumentChecklistsService } from './document-checklists.service.js';

@Module({
  controllers: [DocumentChecklistRulesController, JobDocumentChecklistsController],
  providers: [DocumentChecklistsService],
  exports: [DocumentChecklistsService],
})
export class DocumentChecklistsModule {}
