// Dati di partenza vuoti: i dati reali si caricano con "Ripristina backup" o si inseriscono a mano.
window.SEED = {
  version: 1,
  car: { name: 'La mia auto', plate: '' },
  settings: { orderKm: 2000, soonKm: 1500, orderDays: 30, soonDays: 21, kmReminderDays: 7, notifHour: 9, notifications: false },
  items: [
    { id: 'olio', name: 'Olio motore + filtro olio', intervalKm: 15000, intervalMonths: 12 },
    { id: 'filtro_aria', name: 'Filtro aria motore', intervalKm: 25000, intervalMonths: 0 },
    { id: 'filtro_abitacolo', name: 'Filtro abitacolo', intervalKm: 25000, intervalMonths: 0 },
    { id: 'filtro_gasolio', name: 'Filtro gasolio', intervalKm: 45000, intervalMonths: 0 },
    { id: 'pastiglie', name: 'Pastiglie freno + sensori', intervalKm: 30000, intervalMonths: 0 },
    { id: 'liquido_freni', name: 'Liquido freni', intervalKm: 0, intervalMonths: 24 },
    { id: 'olio_cambio', name: 'Olio cambio', intervalKm: 80000, intervalMonths: 0 }
  ],
  services: [],
  kmLog: [],
  tires: [],
  tireMaxKm: 50000,
  deadlines: [
    { name: 'Bollo auto', date: '', repeatMonths: 12, remindDays: 30 },
    { name: 'Assicurazione RCA', date: '', repeatMonths: 12, remindDays: 30 },
    { name: 'Revisione', date: '', repeatMonths: 24, remindDays: 30 }
  ],
  todos: []
};
