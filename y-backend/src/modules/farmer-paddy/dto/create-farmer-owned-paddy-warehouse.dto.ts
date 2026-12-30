export class CreateFarmerOwnedPaddyWarehouseDto {
  enteringPaddyId?: string;
  /** Entered by the user; must be unique within the active season. */
  billNo: string;
  paddyVariety: string;
  paddyQuantity: string | number;
  riceVariety: string;
  riceQuantity: string | number;
  unit: string;
  ownerName: string;
  receivedDate: string;
  notes?: string;
}
