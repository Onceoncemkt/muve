import type { DiaSemana } from '@/types'

// El servidor corre en UTC, así que cualquier "hoy" derivado de new Date() sin zona
// adelanta el día a partir de las 18:00 en el centro de México. Todo cálculo de fecha
// del negocio (reservaciones del día, ventanas de horario) debe pasar por aquí.

const CIUDADES_PACIFICO = new Set(['ensenada', 'tijuana', 'tecate'])

const DIAS: DiaSemana[] = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado']

const DIAS_POR_NOMBRE_EN: Record<string, DiaSemana> = {
  Sunday: 'domingo',
  Monday: 'lunes',
  Tuesday: 'martes',
  Wednesday: 'miercoles',
  Thursday: 'jueves',
  Friday: 'viernes',
  Saturday: 'sabado',
}

export function zonaHorariaPorCiudad(ciudad: string | null | undefined): string {
  const normalizada = (ciudad ?? '').trim().toLowerCase()
  return CIUDADES_PACIFICO.has(normalizada) ? 'America/Tijuana' : 'America/Mexico_City'
}

/** Fecha (YYYY-MM-DD), hora (HH:MM:SS) y día de la semana actuales en `timeZone`. */
export function partesEnZona(timeZone: string): { fecha: string; hora: string; dia: DiaSemana } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'long',
  })
  const p: Record<string, string> = {}
  for (const part of fmt.formatToParts(new Date())) p[part.type] = part.value
  return {
    fecha: `${p.year}-${p.month}-${p.day}`,
    hora: `${p.hour}:${p.minute}:${p.second}`,
    dia: DIAS_POR_NOMBRE_EN[p.weekday] ?? 'lunes',
  }
}

/** Fecha del negocio desplazada `offsetDias` (0 = hoy, 1 = mañana). */
export function fechaEnZona(timeZone: string, offsetDias = 0): string {
  const hoy = partesEnZona(timeZone).fecha
  if (offsetDias === 0) return hoy
  const [anio, mes, dia] = hoy.split('-').map(Number)
  const base = new Date(Date.UTC(anio, mes - 1, dia))
  base.setUTCDate(base.getUTCDate() + offsetDias)
  return base.toISOString().slice(0, 10)
}

export function fechaHoyEnCiudad(ciudad: string | null | undefined, offsetDias = 0): string {
  return fechaEnZona(zonaHorariaPorCiudad(ciudad), offsetDias)
}

/** Día de la semana de una fecha YYYY-MM-DD, sin depender de la zona del servidor. */
export function diaSemanaDesdeFecha(fecha: string): DiaSemana | null {
  const [anio, mes, dia] = fecha.split('-').map(Number)
  if (!anio || !mes || !dia) return null
  const date = new Date(Date.UTC(anio, mes - 1, dia))
  if (Number.isNaN(date.getTime())) return null
  return DIAS[date.getUTCDay()]
}
