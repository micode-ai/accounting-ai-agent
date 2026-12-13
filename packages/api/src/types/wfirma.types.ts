/**
 * wFirma API Types
 * Based on wFirma API documentation: https://doc.wfirma.pl
 */

// ============================================
// COMMON TYPES
// ============================================

export interface Address {
  street: string;
  city: string;
  zip: string;
  country: string;
}

export interface BankAccount {
  accountNumber: string;
  bankName: string;
  swift?: string;
}

// ============================================
// COMPANY TYPES
// ============================================

export interface WFirmaCompany {
  id: string;
  name: string;
  nip: string;
  regon?: string;
  krs?: string;
  address: Address;
  bankAccounts: BankAccount[];
  email?: string;
  phone?: string;
  website?: string;
  altname?: string;
  vatPayer?: boolean;
  taxType?: string;
  bookStartDate?: string;
  packRights?: string[];
}

// ============================================
// COMPANY ACCOUNTS TYPES
// ============================================

export interface WFirmaCompanyAccount {
  id: string;
  accountNumber: string;
  bankName?: string;
  swift?: string;
  isDefault: boolean;
  currency?: string;
}

// ============================================
// COMPANY ADDRESSES TYPES
// ============================================

export type CompanyAddressType = 'main' | 'correspondence' | 'other';

export interface WFirmaCompanyAddress {
  id: string;
  type: CompanyAddressType;
  street?: string;
  city?: string;
  zip?: string;
  country?: string;
  isMain: boolean;
  buildingNumber?: string;
  flatNumber?: string;
  commune?: string;
  district?: string;
  voivodeship?: string;
}

// ============================================
// COMPANY PACKS (SUBSCRIPTION) TYPES
// ============================================

export type CompanyPackType = 'pack_trade' | 'pack_tradew' | 'pack_book' | 'pack_bookw';

export interface WFirmaCompanyPack {
  id: string;
  pack: CompanyPackType;
  months: number;
  expirationDate: Date;
  status: string;
  created: Date;
  modified: Date;
}

// ============================================
// COMPANY DETAILS (AGGREGATED)
// ============================================

export interface WFirmaCompanyDetails extends WFirmaCompany {
  accounts: WFirmaCompanyAccount[];
  addresses: WFirmaCompanyAddress[];
  pack?: WFirmaCompanyPack;
}

// ============================================
// PUBLIC REGISTRY TYPES
// ============================================

export interface KrsData {
  legalForm?: string;
  shareCapital?: string;
  boardMembers?: { name: string; role: string }[];
  registrationDate?: string;
}

export interface PublicRegistryData {
  nip: string;
  /** Full legal name. Prefers GUS over Biała Lista (GUS covers more entities). */
  name?: string;
  regon?: string;
  krs?: string;
  vatStatus?: 'czynny' | 'zwolniony' | 'niezarejestrowany';
  vatStatusDate?: string;
  verifiedBankAccounts?: string[];
  /** Address of business activity (workingAddress) — single-string form from MF */
  workingAddress?: string;
  /** Residence address (residenceAddress) — single-string form from MF */
  residenceAddress?: string;
  /** Structured street/city/zip from GUS BIR1.1 (preferred when present) */
  street?: string;
  city?: string;
  zip?: string;
  /** GUS entity type: 'P' legal person | 'F' sole prop | 'LP'/'LF' branches */
  entityType?: 'P' | 'F' | 'LP' | 'LF';
  krsData?: KrsData;
}

export interface BankAccountVerification {
  nip: string;
  accountNumber: string;
  /** Date the verification was performed against (YYYY-MM-DD) */
  date: string;
  /** Whether the account is assigned to the entity on the Biała Lista MF registry */
  accountAssigned: boolean;
  /** MF requestId returned by the API; used as legal proof of the check */
  requestId?: string;
}

export interface CompanyFullInfo {
  wfirma: WFirmaCompanyDetails;
  publicRegistry?: PublicRegistryData;
}

// ============================================
// USER TYPES
// ============================================

export interface WFirmaUser {
  id: string;
  name: string;
  email?: string;
  login?: string;
  role?: string;
  isActive: boolean;
}

// ============================================
// USER COMPANY TYPES
// ============================================

export interface WFirmaUserCompany {
  id: string;
  userId: string;
  companyId: string;
  role?: string;
  permissions?: string;
  created?: Date;
  modified?: Date;
}

export interface UserCompanyFilters {
  limit?: number;
  page?: number;
  conditions?: Record<string, unknown>;
}

// ============================================
// CONTRACTOR TYPES
// ============================================

export interface WFirmaContractor {
  id: string;
  name: string;
  nip?: string;
  regon?: string;
  email?: string;
  phone?: string;
  address?: Address;
  bankAccount?: string;
  notes?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface ContractorFilters {
  search?: string;
  nip?: string;
  limit?: number;
  offset?: number;
}

export interface ContractorData {
  name: string;
  nip?: string;
  regon?: string;
  email?: string;
  phone?: string;
  address?: Address;
  bankAccount?: string;
  notes?: string;
}

/**
 * Data for updating an existing contractor
 * All fields are optional since partial updates are supported
 */
export interface ContractorUpdateData {
  name?: string;
  nip?: string;
  regon?: string;
  email?: string;
  phone?: string;
  address?: Partial<Address>;
  bankAccount?: string;
  notes?: string;
}

/**
 * Result of a delete operation
 */
export interface DeleteResult {
  success: boolean;
  id: string;
  message?: string;
}

// ============================================
// FINANCIAL DATA TYPES
// ============================================

/**
 * Document-based yearly totals from wFirma (net, PLN). Not the accounting
 * result: payroll, depreciation, ZUS and manual postings are not included.
 */
export interface FinancialData {
  year: number;
  /** Net sales from sales documents (invoices, bills, receipts, corrections). */
  revenue: number;
  /** Net booked costs from the expenses module. */
  expenses: number;
  /** revenue - expenses */
  profit: number;
  salesDocuments: number;
  expenseDocuments: number;
  /** Proforma, offers, PK ledger entries, drafts and no-effect expenses. */
  skippedDocuments: number;
}

// ============================================
// INVOICE TYPES
// ============================================

/**
 * Raw invoice object as returned by the wFirma API before mapping.
 * Fields are strings because wFirma serialises all numbers as strings.
 */
export interface WFirmaRawInvoice {
  id?: string;
  fullnumber?: string;
  number?: string;
  date?: string;
  disposaldate?: string;
  disposaldate_empty?: string;
  paymentdate?: string;
  paymentmethod?: string;
  type?: string;
  currency?: string;
  currency_name?: string;
  currency_code?: string;
  total?: string;
  brutto?: string;
  netto?: string;
  tax?: string;
  alreadypaid?: string;
  paymentstate?: string;
  paid?: string;
  sended?: string;
  contractor?: string;
  contractor_name?: string;
  contractor_nip?: string;
  contractor_detail?: { name?: string; nip?: string };
  contractorDetail?: { name?: string; nip?: string };
  contractors?: {
    contractor?: { name?: string; nip?: string };
    '0'?: { contractor?: { name?: string; nip?: string } };
  };
  notes?: string;
  created?: string;
  modified?: string;
  ksef_number?: string;
  ksef_reference_number?: string;
  ksef_status?: string;
  invoicecontents?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface WFirmaInvoice {
  id: string;
  invoiceNumber: string;
  issueDate: Date;
  dueDate: Date;
  sellDate?: Date;
  contractorId: string;
  contractorName: string;
  contractorNip?: string;
  items: WFirmaInvoiceItem[];
  total: number;
  totalNet: number;
  totalVat: number;
  currency: string;
  status: WFirmaInvoiceStatus;
  /** Raw wFirma `paymentstate` ('paid' | 'unpaid' | 'remaining'); absent on
   *  non-invoice documents such as PK ledger commands (`ledger_accounting_command`). */
  paymentState?: string;
  /** Raw wFirma document `type` (e.g. 'normal', 'proforma', 'ledger_accounting_command'). */
  documentType?: string;
  paymentMethod?: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
  ksefReferenceNumber?: string;  // KSeF canonical reference (set by wFirma after auto-send)
  ksefStatus?: string;            // KSeF processing status from wFirma
}

export interface WFirmaInvoiceItem {
  name: string;
  quantity: number;
  unit: string;
  priceNet: number;
  vatRate: number;
  totalNet: number;
  totalVat: number;
  totalGross: number;
}

export type WFirmaInvoiceStatus =
  | 'draft'
  | 'issued'
  | 'sent'
  | 'paid'
  | 'unpaid'
  | 'overdue'
  | 'cancelled';

export type InvoiceType = 'normal' | 'proforma' | 'correction' | 'vat' | 'purchase';

export interface WFirmaInvoiceFilters {
  dateFrom?: Date;
  dateTo?: Date;
  status?: WFirmaInvoiceStatus;
  type?: InvoiceType;
  contractorId?: string;
  invoiceNumber?: string;
  limit?: number;
  offset?: number;
  sortBy?: 'date' | 'dueDate' | 'total' | 'invoiceNumber';
  sortOrder?: 'asc' | 'desc';
}

export interface SendInvoiceOptions {
  email?: string;
  subject?: string;
  body?: string;
  page?: 'invoice' | 'original' | 'copy';
  leaflet?: boolean;
  duplicate?: boolean;
}

export interface SendInvoiceResult {
  success: boolean;
  invoiceId: string;
  deliveryId?: string;
  email: string;
  sentAt: Date;
  message?: string;
}

export interface WFirmaNote {
  id: string;
  objectName: string;
  objectId: string;
  text: string;
  created: Date;
  modified: Date;
}

export interface NoteData {
  objectName: string;
  objectId: string;
  text: string;
}

export interface WFirmaInvoiceResponse {
  wfirmaId: string;
  invoiceNumber: string;
  status: string;
  downloadUrl: string;
}

// Invoice type enum (all wFirma document types)
export type WFirmaInvoiceDocumentType =
  | 'normal'           // VAT Invoice
  | 'margin'           // VAT Margin Invoice
  | 'proforma'         // Pro forma
  | 'offer'            // Offer
  | 'receipt_normal'   // Sales Receipt (Non-fiscal)
  | 'receipt_fiscal_normal' // Fiscal Receipt
  | 'income_normal'    // Other Income - Sale
  | 'bill'             // Invoice without VAT
  | 'proforma_bill'
  | 'offer_bill'
  | 'receipt_bill'
  | 'receipt_fiscal_bill'
  | 'income_bill';

// Download PDF options
export interface InvoiceDownloadOptions {
  page?: 'all' | 'invoice' | 'invoicecopy';
  address?: boolean;
  leaflet?: boolean;
  duplicate?: boolean;
}

export interface InvoiceDownloadResult {
  content: Buffer;
  filename: string;
  mimeType: string;
  invoiceId: string;
  invoiceNumber: string;
}

// Invoice content item for creation/editing
export interface InvoiceContentItem {
  name: string;
  count: number;
  unit_count: string;
  price: number;
  unit?: string;
  vat?: string;
}

// Contractor reference for invoice (inline or by ID)
export interface InvoiceContractorRef {
  contractor_id?: string;
  name?: string;
  nip?: string;
  city?: string;
  zip?: string;
  street?: string;
  country?: string;
}

// Create invoice data
export interface CreateInvoiceData {
  contractor: InvoiceContractorRef;
  type: WFirmaInvoiceDocumentType;
  invoicecontents: InvoiceContentItem[];
  date?: string;
  disposaldate?: string;
  paymentdate?: string;
  paymentmethod?: PaymentMethod;
  currency?: string;
  description?: string;
  series?: string;
  alreadypaid_initial?: number;
  tags?: string[];
}

// Update invoice data
export interface UpdateInvoiceData {
  contractor?: InvoiceContractorRef;
  type?: WFirmaInvoiceDocumentType;
  invoicecontents?: InvoiceContentItem[];
  date?: string;
  disposaldate?: string;
  paymentdate?: string;
  paymentmethod?: PaymentMethod;
  currency?: string;
  description?: string;
  alreadypaid?: number;
}

// Fiscalize result
export interface FiscalizeResult {
  success: boolean;
  invoiceId: string;
  fiscalized: boolean;
  message?: string;
}

// ============================================
// SYNC TYPES
// ============================================

export interface SyncResult {
  success: boolean;
  syncedAt: Date;
  itemsSynced: number;
  errors?: string[];
}

// ============================================
// API RESPONSE TYPES
// ============================================

export interface WFirmaApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface WFirmaApiError {
  code: string;
  message: string;
  details?: any;
}

// ============================================
// CONFIGURATION TYPES
// ============================================

export interface WFirmaConfig {
  accessKey: string;
  secretKey: string;
  appKey: string;
  apiUrl: string;
  companyId?: string;
  timeout?: number;
  retryAttempts?: number;
}

// ============================================
// PAYMENT TYPES
// ============================================

export type PaymentMethod =
  | 'transfer'
  | 'cash'
  | 'card'
  | 'compensation'
  | 'other';

export type PaymentAccount = 'currency' | 'pln';

export interface WFirmaPayment {
  id: string;
  objectName: 'invoice' | 'expense';
  objectId: string;
  value: number;
  currency?: string;
  valuePln?: number;
  account?: PaymentAccount;
  date: Date;
  paymentMethod?: PaymentMethod;
  paymentType?: string;
  initial: boolean;
  type: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentFilters {
  objectName?: 'invoice' | 'expense';
  objectId?: string;
  dateFrom?: Date;
  dateTo?: Date;
  paymentMethod?: PaymentMethod;
  minAmount?: number;
  maxAmount?: number;
  limit?: number;
  offset?: number;
}

export interface PaymentData {
  objectName: 'invoice' | 'expense';
  objectId: string;
  value: number;
  account?: PaymentAccount;
  valuePln?: number;
  date: Date;
  paymentMethod?: PaymentMethod;
}

export interface PaymentUpdateData {
  value?: number;
  account?: PaymentAccount;
  valuePln?: number;
  date?: Date;
  paymentMethod?: PaymentMethod;
}

// ============================================
// EXPENSE TYPES
// ============================================

export type ExpenseType = 'invoice' | 'bill' | 'vat_exempt';
export type AccountingEffect = 'kpir_and_vat' | 'kpir' | 'vat' | 'nothing';
export type WarehouseType = 'simple' | 'extended';
export type TaxEvaluationMethod = 'netto' | 'brutto';
export type ExpensePartType = 'rates' | 'positions';
export type ExpenseSchema = 'cost' | 'purchase_trade_goods' | 'vehicle_fuel' | 'vehicle_expense';

export interface WFirmaExpense {
  id: string;
  type: ExpenseType;
  date: Date;
  taxregisterDate?: Date;
  paymentDate?: Date;
  paymentMethod?: PaymentMethod;
  paid: boolean;
  alreadypaidInitial: number;
  currency: string;
  accountingEffect: AccountingEffect;
  warehouseType?: WarehouseType;
  schemaVatCashbox: boolean;
  wnt: boolean;
  serviceImport: boolean;
  serviceImport2: boolean;
  cargoImport: boolean;
  splitPayment: boolean;
  draft: boolean;
  taxEvaluationMethod: TaxEvaluationMethod;

  // Related objects
  contractorId?: string;
  contractorName?: string;
  contractorNip?: string;

  // Totals
  total: number;
  totalNet: number;
  totalVat: number;

  // Import source — wFirma uses `parser: 'ubl21'` for expenses that entered
  // the system via a structured e-invoice (KSeF/UBL 2.1). Other values
  // include 'scanye', 'gemini' (OCR) or empty (manual entry).
  parser?: string;

  // Parts/items
  parts: WFirmaExpensePart[];

  createdAt: Date;
  updatedAt: Date;
}

export interface WFirmaExpensePart {
  id: string;
  expensePartType: ExpensePartType;
  schema: ExpenseSchema;
  goodAction?: string;
  goodId?: string;
  name?: string;
  unit?: string;
  unitId?: string;
  count: number;
  price: number;
  vatCode: string;
  totalNet: number;
  totalVat: number;
  totalGross: number;
}

export interface ExpenseFilters {
  dateFrom?: Date;
  dateTo?: Date;
  contractorId?: string;
  contractorName?: string;
  paid?: boolean;
  type?: ExpenseType;
  accountingEffect?: AccountingEffect;
  limit?: number;
  offset?: number;
}

/** Single line item for `WFirmaExpenseService.createExpense`. */
export interface CreateExpenseItem {
  /** Free-text item name shown on the expense */
  name: string;
  /** Total NET amount for this line in the document's currency */
  totalNet: number;
  /** Total VAT amount for this line in the document's currency */
  totalVat: number;
  /** Total GROSS amount for this line in the document's currency */
  totalGross: number;
  /**
   * VAT rate as a string, matching wFirma's invoice payload convention
   * (e.g. '23', '8', '5', '0', 'zw', 'np'). Defaults to '23' if omitted.
   */
  vat?: string;
  /** Quantity (defaults to 1) */
  count?: number;
  /**
   * wFirma expense schema for this line. 'cost' is the safe default for
   * generic receipt purchases; 'vehicle_fuel' / 'vehicle_expense' would
   * be used by future vehicle-aware flows.
   */
  schema?: ExpenseSchema;
  /** wFirma expense_part type — 'rates' (rate-based) or 'positions' (item-based) */
  expensePartType?: ExpensePartType;
}

/** Input for `WFirmaExpenseService.createExpense`. */
export interface CreateExpenseData {
  type: ExpenseType;
  /** Issue date YYYY-MM-DD; defaults to today on the wFirma side if omitted */
  date?: string;
  /** Payment due date YYYY-MM-DD */
  paymentDate?: string;
  paymentMethod?: PaymentMethod;
  currency?: string;
  /** Free-text description / number of the source document (faktura number, paragon hash, etc.) */
  description?: string;
  /** wFirma assumes 'kpir_and_vat' for VAT-registered users; override for special cases */
  accountingEffect?: AccountingEffect;
  /** 'netto' (default) means line totals are NET and VAT gets added; 'brutto' means lines are GROSS */
  taxEvaluationMethod?: TaxEvaluationMethod;
  /** wFirma contractor id — REQUIRED. Caller is responsible for resolving by NIP first. */
  contractorId: string;
  items: CreateExpenseItem[];
}

// ============================================
// VEHICLE TYPES
// ============================================

export type VehicleType = 'truck' | 'car' | 'motor' | 'motor-bike';
export type VehicleOwnership = 'leasing' | 'private' | 'other';
export type TruckType = 'normal' | 'quasi';
export type TaxPurpose = 'mixed' | 'company';

export interface WFirmaVehicle {
  id: string;
  name: string;
  register: string;
  type: VehicleType;
  ownership: VehicleOwnership;
  truckType?: TruckType;
  taxPurpose?: TaxPurpose;
  vatLeasingBelowLimit?: boolean;
  vatLeasingDate?: Date;
  vatLeasingValue?: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface VehicleFilters {
  search?: string;
  type?: VehicleType;
  ownership?: VehicleOwnership;
  limit?: number;
  offset?: number;
}

export interface VehicleData {
  name: string;
  register: string;
  type: VehicleType;
  ownership: VehicleOwnership;
  truckType?: TruckType;
  taxPurpose?: TaxPurpose;
  vatLeasingBelowLimit?: boolean;
  vatLeasingDate?: Date;
  vatLeasingValue?: number;
}

export interface VehicleUpdateData extends Partial<VehicleData> {}

// ============================================
// TERM TYPES (Appointments/Deadlines)
// ============================================

export type TermType = 'normal' | 'cycle_day_of_week' | 'cycle_day_of_month';

export interface WFirmaTerm {
  id: string;
  date: Date;
  hour?: string;
  description?: string;
  groupId?: string;
  type: TermType;
  contractorId?: string;
  contactId?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface TermFilters {
  dateFrom?: Date;
  dateTo?: Date;
  type?: TermType;
  groupId?: string;
  contractorId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface TermData {
  date: Date;
  hour?: string;
  description?: string;
  termGroupId?: string;
  type?: TermType;
  contractorId?: string;
  contactId?: string;
}

export interface TermUpdateData extends Partial<TermData> {}

// ============================================
// TERM GROUP TYPES
// ============================================

export interface WFirmaTermGroup {
  id: string;
  name: string;
  isReadonly: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface TermGroupFilters {
  search?: string;
  limit?: number;
  offset?: number;
}

export interface TermGroupData {
  name: string;
  isReadonly?: boolean;
}

export interface TermGroupUpdateData extends Partial<TermGroupData> {}

// ============================================
// DECLARATION TYPES (JPK VAT & PIT)
// ============================================

export interface JpkVatParams {
  year: number;
  month: number;
}

export interface PitParams {
  year: number;
  type: 'pit36' | 'pit36l' | 'pit28';
}

export type DeclarationType = 'jpk_vat' | 'pit';

export interface DeclarationResult {
  xml: string;
  filename: string;
  type: DeclarationType;
  generatedAt: Date;
}

// ============================================
// DOCUMENT TYPES
// ============================================

export type DocumentType = 'file' | 'document_template' | 'url';
export type DocumentSet = 'book' | 'crm' | 'declaration' | 'staff' | 'warehouse';

export interface WFirmaDocument {
  id: string;
  objectName?: string;
  objectId?: string;
  name: string;
  text?: string;
  url?: string;
  filename?: string;
  mime?: string;
  size?: number;
  icon?: string;
  type: DocumentType;
  set: DocumentSet;
  tags?: string[];
  created: Date;
  modified: Date;
}

export interface DocumentFilters {
  objectName?: string;
  objectId?: string;
  type?: DocumentType;
  set?: DocumentSet;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface DocumentData {
  objectName?: string;
  objectId?: string;
  name: string;
  text?: string;
  url?: string;
  type: DocumentType;
  set: DocumentSet;
  tags?: string[];
}

// ============================================
// LEDGER ACCOUNTANT YEAR TYPES (Fiscal Years)
// ============================================

export interface WFirmaLedgerAccountantYear {
  id: string;
  symbol: string;
  start: Date;
  stop: Date;
}

export interface LedgerAccountantYearFilters {
  limit?: number;
  page?: number;
}

// ============================================
// LEDGER OPERATION SCHEMA TYPES (Accounting Schemas)
// ============================================

export interface WFirmaLedgerOperationSchema {
  id: string;
  name: string;
  category: string;
  visibility: string;
  ledgerAccountantYearId?: string;
  ledgerAccountantYear?: WFirmaLedgerAccountantYear;
}

export interface LedgerOperationSchemaFilters {
  ledgerAccountantYearId?: string;
  category?: string;
  limit?: number;
  page?: number;
}

// ============================================
// TAX REGISTER TYPES (KPiR)
// ============================================

export interface TaxRegisterEntry {
  lp: number;
  date: string;
  name: string;
  description: string;
  incomeSale: number;
  incomeOdd: number;
  income: number;
  expensePurchase: number;
  expensePurchaseCost: number;
  expenseSalaries: number;
  expenseOdd: number;
  expense: number;
  inventory: number;
  expenseResearchDescription: string;
  expenseResearch: number;
  annotation: string;
  expenseCorrection: boolean;
  contractorName: string;
  contractorAddress: string;
}

export interface TaxRegisterSum {
  month: number;
  incomeSale: number;
  incomeOdd: number;
  income: number;
  expensePurchase: number;
  expensePurchaseCost: number;
  expenseSalaries: number;
  expenseOdd: number;
  expense: number;
  expenseResearch: number;
}

export interface TaxRegisterResult {
  entries: TaxRegisterEntry[];
  sums: TaxRegisterSum[];
  totalSums: TaxRegisterSum[];
}

export interface TaxRegisterParams {
  year: number;
  month?: number;
}
