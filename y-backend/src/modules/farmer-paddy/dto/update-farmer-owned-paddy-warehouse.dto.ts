export class UpdateFarmerOwnedPaddyWarehouseDto {
  enteringPaddyId?: string;
  /** Entered by the user; must be unique within the record's season. */
  billNo?: string;
  paddyVariety?: string;
  paddyQuantity?: string | number;
  riceVariety?: string;
  riceQuantity?: string | number;
  unit?: string;
  ownerName?: string;
  receivedDate?: string;
  notes?: string | null;
}
