export const marketKinds=['food','medicine','hotel','flight','home']
export const deliveryKind=k=>['grocery','food','medicine'].includes(k)
export const reservationKind=k=>['hotel','flight','home'].includes(k)
export const serviceNames={
  food:'Food delivery',medicine:'Medicine delivery',hotel:'Hotels',flight:'Flights',home:'Home maintenance',
  grocery:'Groceries',ambulance:'Ambulance',merchant:'Merchant dashboard',
}
export const businessNames={food:'Restaurant',medicine:'Pharmacy',hotel:'Hotel',flight:'Travel agency',home:'Home service provider'}
export const trades=['Plumbing','Electrical','AC service','Appliance repair','Carpentry','Painting','Cleaning','Other']
export const bookingDate={hotel:'Check-in',flight:'Departure',home:'Visit'}
