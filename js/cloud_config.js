// Configuración pública del proyecto Supabase (Opción A — Costo $0, sin depender de TI de EDUGEM).
// IMPORTANTE: Aquí ÚNICAMENTE van la URL pública y la "anon/publishable key" de su proyecto Supabase.
// NUNCA colocar contraseñas ni la "service_role key". La seguridad real la imponen PostgreSQL RLS
// y el acceso privado únicamente para los 1-2 usuarios creados por usted (registro público desactivado).
export const CLOUD_DEFAULT_CONFIG = {
  supabaseUrl: 'https://jrtobdebhezyikgvmxvv.supabase.co',
  supabaseAnonKey: 'sb_publishable_WyPDJRpeu6r0YS-ZHzfCIw_9Krcc_-d'
};
