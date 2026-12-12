import { prisma } from '../../lib/prisma';
import { taxCalendarService } from '../tax-calendar.instance';
import { wfirmaServiceFactory } from '../wfirma-integration-factory.instance';
import { RemindersService } from './reminders.service';

export const remindersService = new RemindersService({
  prisma,
  taxCalendar: taxCalendarService,
  wfirmaFactory: wfirmaServiceFactory,
});
