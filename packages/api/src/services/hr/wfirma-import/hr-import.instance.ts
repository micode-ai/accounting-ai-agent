import { prisma } from '../../../lib/prisma';
import { HrImportService } from './hr-import.service';

export const hrImportService = new HrImportService(prisma);
