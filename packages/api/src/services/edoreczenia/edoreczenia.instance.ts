import { prisma } from '../../lib/prisma';
import { cryptoService } from '../crypto.instance';
import { telegramBotService } from '../telegram-bot/telegram-bot.instance';
import { EDoreczeniaCertificateService } from './certificate.service';
import { EDoreczeniaConfigService, ActiveConfig } from './config.service';
import { EDoreczeniaDeadlineService } from './deadline.service';
import { LetterAnalysisService, LetterAnalysisSchema } from './letter-analysis.service';
import { MailboxPollerService } from './mailbox-poller.service';
import { EDoreczeniaReminderService } from './edoreczenia-reminder.service';
import { EDoreczeniaService } from './edoreczenia.service';
import { UAApiClient } from './ua-api-client';
import { EDoreczeniaTokenProvider } from './ua-token-provider';

const certService = new EDoreczeniaCertificateService();
const configService = new EDoreczeniaConfigService(prisma, cryptoService, certService);
const deadlineService = new EDoreczeniaDeadlineService(prisma);

// Structured-output model factory. Reuses the runner's public static
// `LangGraphAgentRunner.createModel` + the user's stored LLM credentials.
// Both dependencies are pulled in with a DYNAMIC import (resolved at call
// time, not module load) to break the load-time cycle
// runner → edoreczenia.instance → telegram-bot.instance → ai-chat.instance → runner.
const analysisService = new LetterAnalysisService(async (userId: string) => {
  const { credentialsService } = await import('../credentials.instance');
  const { LangGraphAgentRunner } = await import('../ai-chat/langgraph-agent-runner');
  const creds = await credentialsService.getLLMCredentials(userId);
  if (!creds?.apiKey) throw new Error('No LLM API key configured');
  const model = LangGraphAgentRunner.createModel(creds.provider, creds.apiKey, creds.model);
  return (model as unknown as { withStructuredOutput: (s: unknown) => { invoke: (m: unknown) => Promise<never> } })
    .withStructuredOutput(LetterAnalysisSchema);
});

export const edoreczeniaReminderService = new EDoreczeniaReminderService(telegramBotService);

// INT (test) endpoints from the gov integration guide (Załącznik 1a). PROD values must be
// supplied via env once PROD access is granted.
const UA_BASE_URL = process.env.EDORECZENIA_UA_BASE_URL ?? 'https://uaapi-int-ow.poczta-polska.pl/api/v3';
const IAM_BASE_URL = process.env.EDORECZENIA_IAM_BASE_URL ?? 'https://int-ow.edoreczenia.gov.pl/auth/realms/EDOR';
/** Must equal the system name entered when the system is added in the mailbox's Moduł uprawnień. */
export const EDORECZENIA_SYSTEM_NAME = process.env.EDORECZENIA_SYSTEM_NAME ?? 'eksiegowyai';

export const mailboxPoller = new MailboxPollerService({
  prisma,
  configService,
  clientFactory: (cfg: ActiveConfig) => {
    if (!cfg.adeAddress) throw new Error('e-Doręczenia config has no ADE address');
    return new UAApiClient({
      baseUrl: UA_BASE_URL,
      adeAddress: cfg.adeAddress,
      tokenProvider: new EDoreczeniaTokenProvider({
        iamBaseUrl: IAM_BASE_URL,
        adeAddress: cfg.adeAddress,
        systemName: EDORECZENIA_SYSTEM_NAME,
        privateKeyPem: cfg.privateKeyPem,
      }),
    });
  },
  analysisService,
  deadlineService,
  onNewLetter: (userId, letterId) => edoreczeniaReminderService.alertNewLetter(userId, letterId),
});

export const edoreczeniaService = new EDoreczeniaService({ prisma, configService, certService, deadlineService });
