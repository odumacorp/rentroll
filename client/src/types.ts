export type UnitStatus = 'occupied_paid' | 'occupied_overdue' | 'occupied_billed' | 'vacant'
export type BillStatus = 'paid' | 'partial' | 'unpaid' | 'overdue'

export interface Building {
  numbering?: string | null
  id: number; name: string; address: string | null
  landlord_display_name: string | null; landlord_phone: string | null; landlord_email: string | null
  payment_instructions: string | null; currency: string; due_day: number
  water_rate: number; electricity_rate: number
  mpesa_enabled: number; mpesa_shortcode: string | null; mpesa_account_hint: string | null
  design: string | null; location: string | null; icon?: string | null; icon_color?: string | null
}
export interface UnitSummaryRow {
  id: number; label: string; floor: number; position: number; type: string; size_sqm: number | null
  status: UnitStatus; balance: number; overdue_amount: number; oldest_days_overdue: number; credit: number
  price: number | null; list_price: number | null
  tenant_name: string | null; rent: number | null; cover_url: string | null; wing: Side | null; blank?: boolean; balcony?: number | null; width_m?: number | null; length_m?: number | null
}
export type Side = 'N' | 'E' | 'S' | 'W'
/** An empty spot left by a deleted unit. */
export interface Blank { id: number; floor: number; position: number; wing: Side | null; type: string | null; size_sqm: number | null; width_m: number | null; length_m: number | null }
export interface BuildingResponse { blanks: Blank[];
  building: Building; units: UnitSummaryRow[]; today: string
  type_prices: { type: string; rent: number }[]
  config: { daraja: boolean; sms: boolean; email: boolean }
}
export interface Tenant { group_id?: number | null; id: number; name: string; phone: string | null; email: string | null; national_id: string | null }
export interface Lease {
  id: number; unit_id: number; tenant_id: number; start_date: string; end_date: string | null
  monthly_rent: number; deposit: number; garbage?: number; active: number
  moved_out_on?: string | null; deposit_refunded?: number; deposit_deductions?: number; move_out_note?: string | null
}
export interface BillItem {
  id: number; kind: 'rent' | 'water' | 'electricity' | 'custom'; description: string
  quantity: number | null; unit_price: number | null; prev_reading: number | null; curr_reading: number | null; amount: number
}
export interface Bill {
  id: number; unit_id: number; lease_id: number; period: string; issue_date: string; due_date: string
  total: number; paid: number; balance: number; status: BillStatus; days_overdue: number; sent_at: string | null; note: string | null
  items?: BillItem[]; unit_label?: string; tenant_name?: string
}
export interface Payment {
  id: number; unit_id: number; bill_id: number | null; amount: number; method: 'mpesa' | 'cash' | 'bank' | 'deposit'
  reference: string | null; paid_at: string; note: string | null; period?: string | null; reversal_of?: number | null
}
export interface Photo { id: number; url: string; caption: string | null; is_cover: number }
export interface UnitRow {
  id: number; label: string; floor: number; type: string; size_sqm: number | null; notes: string | null; wing: Side | null
  price: number | null; removed_at?: string | null; balcony?: number | null; width_m?: number | null; length_m?: number | null
  water_mode: 'metered' | 'flat' | 'none'; water_flat: number; elec_mode: 'metered' | 'flat' | 'token' | 'none'; elec_flat: number
}
export interface UnitDetail {
  unit: UnitRow; standard_price: number | null; list_price: number | null; lease: Lease | null; tenant: Tenant | null
  summary: { status: UnitStatus; balance: number; overdue_amount: number; oldest_days_overdue: number; credit: number }
  photos: Photo[]; bills: (Bill & { items: BillItem[] })[]; payments: Payment[]
  past_leases: (Lease & { tenant_name: string })[]
  last_readings: { water: number | null; electricity: number | null }
  rates: { water: number; electricity: number }
}
export interface Dashboard {
  period: string
  occupancy: { total: number; occupied: number; vacant: number; rate: number }
  expected_rent: number; billed: number; collected: number; outstanding: number; arrears_units: number
  overdue: { unit_id: number; label: string; tenant_name: string; phone: string | null; former: boolean; amount: number; days_overdue: number; bills: number }[]
  trend: { period: string; billed: number; collected: number }[]
}
export interface TenantRow extends Tenant {
  group_id: number | null; group_name: string | null; group_color: string | null
  unit_id: number | null; unit_label: string | null; unit_type: string | null; unit_floor: number | null
  building_id: number | null; building_name: string | null
  lease_id: number | null; monthly_rent: number | null; start_date: string | null; end_date: string | null; deposit: number | null
  balance: number; overdue_amount: number; days_overdue: number
}
export interface TenantGroup { id: number; name: string; color: string; count?: number }
export interface PropertyRow { icon?: string | null; icon_color?: string | null; id: number; name: string; location: string | null; address: string | null; currency: string; units: number; occupied: number; occupancy: number; outstanding: number; arrears_units: number; expected_rent: number }
export interface NotifyResult { sent: number; simulated: number; failed: number; skipped: number; results: { label: string; channel: string; status: string; detail?: string }[] }
export interface NotifyPreview { recipients: number; sms: number; email: number; samples: { label: string; text: string; phone: string | null; email: string | null }[] }

export interface UtilityForm { mode: 'metered' | 'flat' | 'token' | 'none'; prev: string; curr: string; rate: string; flat: string }
export interface DraftForm { unit_id: number; rent: string; water: UtilityForm; electricity: UtilityForm; custom: { description: string; amount: string }[] }
export interface ApiUtility { mode: UtilityForm['mode']; prev?: number | null; curr?: number | null; rate?: number | null; flat?: number | null }
export interface ApiDraft { unit_id: number; rent: number; water: ApiUtility; electricity: ApiUtility; custom: { description: string; amount: number }[] }
