/** GST state and union territory codes (first two digits of a GSTIN). */
export const GST_STATES: Readonly<Record<string, { name: string; ut: boolean }>> = {
  '01': { name: 'Jammu and Kashmir', ut: true },
  '02': { name: 'Himachal Pradesh', ut: false },
  '03': { name: 'Punjab', ut: false },
  '04': { name: 'Chandigarh', ut: true },
  '05': { name: 'Uttarakhand', ut: false },
  '06': { name: 'Haryana', ut: false },
  '07': { name: 'Delhi', ut: true },
  '08': { name: 'Rajasthan', ut: false },
  '09': { name: 'Uttar Pradesh', ut: false },
  '10': { name: 'Bihar', ut: false },
  '11': { name: 'Sikkim', ut: false },
  '12': { name: 'Arunachal Pradesh', ut: false },
  '13': { name: 'Nagaland', ut: false },
  '14': { name: 'Manipur', ut: false },
  '15': { name: 'Mizoram', ut: false },
  '16': { name: 'Tripura', ut: false },
  '17': { name: 'Meghalaya', ut: false },
  '18': { name: 'Assam', ut: false },
  '19': { name: 'West Bengal', ut: false },
  '20': { name: 'Jharkhand', ut: false },
  '21': { name: 'Odisha', ut: false },
  '22': { name: 'Chhattisgarh', ut: false },
  '23': { name: 'Madhya Pradesh', ut: false },
  '24': { name: 'Gujarat', ut: false },
  '26': { name: 'Dadra and Nagar Haveli and Daman and Diu', ut: true },
  '27': { name: 'Maharashtra', ut: false },
  '29': { name: 'Karnataka', ut: false },
  '30': { name: 'Goa', ut: false },
  '31': { name: 'Lakshadweep', ut: true },
  '32': { name: 'Kerala', ut: false },
  '33': { name: 'Tamil Nadu', ut: false },
  '34': { name: 'Puducherry', ut: true },
  '35': { name: 'Andaman and Nicobar Islands', ut: true },
  '36': { name: 'Telangana', ut: false },
  '37': { name: 'Andhra Pradesh', ut: false },
  '38': { name: 'Ladakh', ut: true },
  '97': { name: 'Other Territory', ut: true },
};

/** Place-of-supply code used for supplies to a location outside India. */
export const OUTSIDE_INDIA = '96';

export function isValidStateCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(GST_STATES, code);
}
