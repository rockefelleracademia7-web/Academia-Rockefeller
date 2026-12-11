export const SUPABASE_URL = 'https://eaemtidnmftobmzauwfn.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_tF0dGr31j5k1KfSOZtgoew_9Fvn0ZVU';

// Usamos sessionStorage: mantiene la sesión mientras la pestaña está abierta (incluso al recargar F5),
// pero cierra automáticamente la sesión al cerrar el navegador/pestaña.
export const supabase = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  {
    auth: {
      storage: window.sessionStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false
    }
  }
);

// Cliente secundario sin sesión persistente para que el Admin cree cuentas sin cerrar su propia sesión
export const supabaseAdminAuth = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    }
  }
);

export const SEDES_NOMBRES = {
  jauja: 'Jauja',
  huancayo: 'Huancayo',
  acolla: 'Acolla'
};

// Contactos de soporte técnico. Se usan en la pantalla de login y en el pie de la app.
export const SOPORTE_CONTACTOS = [
  { nombre: 'Aylin Yap', telefono: '990444899' },
  { nombre: 'Nayara Yap', telefono: '953316562' },
  { nombre: 'Hirokito Kato', telefono: '961005126' }
];

export function formatearTutoresSalon(grado) {
  const lista = [];
  if (grado?.tutor) {
    lista.push(`${grado.tutor.nombres} ${grado.tutor.apellidos}`);
  }
  if (grado?.tutor2) {
    lista.push(`${grado.tutor2.nombres} ${grado.tutor2.apellidos}`);
  }
  return lista.length > 0 ? lista.join(' / ') : 'Sin asignar';
}

export function fechaHoyPeru() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

export function formatearFechaLatam(fechaISO) {
  if (!fechaISO) return '';
  // Acepta "YYYY-MM-DD" y tambien timestamps ("YYYY-MM-DDTHH:mm:ss...").
  const texto = String(fechaISO).split('T')[0];
  const [anio, mes, dia] = texto.split('-');
  if (!anio || !mes || !dia) return String(fechaISO);
  return `${dia}/${mes}/${anio}`;
}
