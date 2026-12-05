import { Module } from '@nestjs/common';
import {
  BranchesController,
  DepartmentsController,
  DesignationsController,
} from './org-structure.controller.js';
import { OrgStructureService } from './org-structure.service.js';

@Module({
  controllers: [
    BranchesController,
    DepartmentsController,
    DesignationsController,
  ],
  providers: [OrgStructureService],
  exports: [OrgStructureService],
})
export class OrgStructureModule {}
