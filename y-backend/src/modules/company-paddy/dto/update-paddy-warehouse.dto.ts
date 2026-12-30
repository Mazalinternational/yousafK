export class UpdatePaddyWarehouseDto {
  enteringPaddyId?: string;
  /** Entered by the user; must be unique within the record's season. */
  billNo?: string;
  variety?: string;
  quantity?: string | number;
  unit?: string;
  ownerName?: string;
  rate?: string | number;
  paymentType?: string;
  paidAmount?: string | number;
  paymentChannel?: string;
  sarafId?: string | null;
  sarafLedgerCurrencyId?: string | null;
  receivedDate?: string;
  notes?: string | null;
}
