import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as createAdmin } from '@supabase/supabase-js'
import { formatHora, validarGeneroClase, type DiaSemana, type GeneroPerfil, type TipoClaseGenero } from '@/types'
import { getEmailFrom } from '@/lib/email'
import { enviarPushAUsuarios, obtenerStaffIdsPorNegocio } from '@/lib/push/server'
import {
  CREDITOS_POR_PLAN,
  normalizarCategoriaNegocio,
  normalizarPlan,
  puedeReservarConPlan,
} from '@/lib/planes'
import { planExpirado, resolverVentanaCiclo } from '@/lib/ciclos'
import {
  diaSemanaDesdeFecha,
  fechaHoyEnCiudad,
  partesEnZona,
  zonaHorariaPorCiudad,
} from '@/lib/fechas'

// Los restaurantes no tienen clases ni horarios: el beneficio es el acceso por día. Para no
// tocar el esquema (reservaciones.horario_id es NOT NULL y todos los paneles hacen join con
// horarios), la reservación se cuelga de un horario genérico 00:00-23:59 que se crea la
// primera vez que alguien reserva ese día de la semana.
const HORA_INICIO_RESTAURANTE = '00:00:00'
const HORA_FIN_RESTAURANTE = '23:59:00'
const CAPACIDAD_RESTAURANTE = 9999

const COLUMNAS_HORARIO = 'id, capacidad_total, activo, dia_semana, hora_inicio, negocio_id, nombre_coach, tipo_clase, tipo_servicio, tipo_clase_genero'

type HorarioReserva = {
  id: string
  capacidad_total: number | null
  activo: boolean
  dia_semana: DiaSemana
  hora_inicio: string
  negocio_id: string
  nombre_coach: string | null
  tipo_clase: string | null
  tipo_servicio: string | null
  tipo_clase_genero: TipoClaseGenero | null
}

type HorarioRelacionReserva = {
  tipo_servicio?: string | null
  negocio_id?: string | null
}
type ReservacionCiclo = {
  horarios: HorarioRelacionReserva | HorarioRelacionReserva[] | null
}

function obtenerHorarioRelacionado(relacion: HorarioRelacionReserva | HorarioRelacionReserva[] | null | undefined) {
  if (Array.isArray(relacion)) return relacion[0] ?? null
  return relacion ?? null
}

function costoCreditoPorTipoServicio(tipoServicio: string | null | undefined) {
  return tipoServicio === 'gym' ? 0.5 : 1
}
/**
 * Devuelve el horario genérico del restaurante para ese día de la semana, creándolo la
 * primera vez. Se identifica por hora_inicio 00:00 para no chocar con horarios reales que
 * el negocio ya tuviera cargados.
 */
async function obtenerOCrearHorarioRestaurante(
  db: ReturnType<typeof admin>,
  negocioId: string,
  dia: DiaSemana
): Promise<HorarioReserva | null> {
  const buscar = async () => {
    const { data } = await db
      .from('horarios')
      .select(COLUMNAS_HORARIO)
      .eq('negocio_id', negocioId)
      .eq('dia_semana', dia)
      .eq('hora_inicio', HORA_INICIO_RESTAURANTE)
      .limit(1)
      .maybeSingle<HorarioReserva>()
    return data
  }

  const existente = await buscar()
  if (existente) return existente

  const { data: creado, error } = await db
    .from('horarios')
    .insert({
      negocio_id: negocioId,
      dia_semana: dia,
      hora_inicio: HORA_INICIO_RESTAURANTE,
      hora_fin: HORA_FIN_RESTAURANTE,
      capacidad_total: CAPACIDAD_RESTAURANTE,
      activo: true,
      tipo_servicio: 'clase',
    })
    .select(COLUMNAS_HORARIO)
    .single<HorarioReserva>()

  if (error || !creado) {
    // Otra reservación simultánea pudo haberlo creado primero.
    return await buscar()
  }
  return creado
}


function normalizarTextoOpcional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const limpio = value.trim()
  return limpio.length > 0 ? limpio : null
}

function faltaRelacion(error: { message?: string } | null | undefined, relation: string) {
  const message = error?.message?.toLowerCase() ?? ''
  return message.includes(relation.toLowerCase()) && message.includes('does not exist')
}

function faltaColumna(error: { message?: string } | null | undefined, columna: string) {
  const message = error?.message?.toLowerCase() ?? ''
  return message.includes('column') && message.includes(columna.toLowerCase())
}

function detalleHorario(tipoClase: string | null, nombreCoach: string | null) {
  const partes: string[] = []
  if (tipoClase) partes.push(`Clase: ${tipoClase}`)
  if (nombreCoach) partes.push(`Coach: ${nombreCoach}`)
  return partes.length > 0 ? partes.join(' · ') : null
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function plantillaConfirmacionReserva({
  nombreUsuario,
  negocioNombre,
  fecha,
  hora,
  tipoClase,
  nombreCoach,
}: {
  nombreUsuario: string
  negocioNombre: string
  fecha: string
  hora: string
  tipoClase: string | null
  nombreCoach: string | null
}) {
  const nombreSeguro = escapeHtml(nombreUsuario)
  const negocioSeguro = escapeHtml(negocioNombre)
  const fechaSegura = escapeHtml(fecha)
  const horaSegura = escapeHtml(hora)
  const tipoClaseSeguro = tipoClase ? escapeHtml(tipoClase) : null
  const nombreCoachSeguro = nombreCoach ? escapeHtml(nombreCoach) : null

  return `
    <div style="font-family: Inter, Arial, sans-serif; background: #0A0A0A; color: #ffffff; padding: 24px;">
      <div style="max-width: 520px; margin: 0 auto; border: 1px solid #1f1f1f; border-radius: 12px; padding: 24px;">
        <p style="font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #9ca3af; margin: 0 0 16px;">MUVET</p>
        <h1 style="font-size: 28px; line-height: 1.2; margin: 0 0 16px;">Reservación confirmada</h1>
        <p style="font-size: 15px; line-height: 1.6; color: #d1d5db; margin: 0 0 10px;">
          Hola ${nombreSeguro}, tu reservación en <strong>${negocioSeguro}</strong> está confirmada.
        </p>
        <p style="font-size: 15px; line-height: 1.6; color: #d1d5db; margin: 0;">
          Fecha: <strong>${fechaSegura}</strong><br />
          Hora: <strong>${horaSegura}</strong>
          ${tipoClaseSeguro ? `<br />Tipo de clase: <strong>${tipoClaseSeguro}</strong>` : ''}
          ${nombreCoachSeguro ? `<br />Coach: <strong>${nombreCoachSeguro}</strong>` : ''}
        </p>
      </div>
    </div>
  `
}

function etiquetaPlan(plan: 'basico' | 'plus' | 'total') {
  if (plan === 'plus') return 'PLUS'
  if (plan === 'total') return 'TOTAL'
  return 'BÁSICO'
}

function plantillaNuevaReservacionNegocio({
  nombreUsuario,
  planUsuario,
  fecha,
  hora,
  tipoServicio,
  tieneLesiones,
}: {
  nombreUsuario: string
  planUsuario: 'basico' | 'plus' | 'total'
  fecha: string
  hora: string
  tipoServicio: string
  tieneLesiones: boolean
}) {
  const nombreSeguro = escapeHtml(nombreUsuario)
  const fechaSegura = escapeHtml(fecha)
  const horaSegura = escapeHtml(hora)
  const tipoServicioSeguro = escapeHtml(tipoServicio)
  const planSeguro = escapeHtml(etiquetaPlan(planUsuario))

  return `
    <div style="font-family: Inter, Arial, sans-serif; background: #0A0A0A; color: #ffffff; padding: 24px;">
      <div style="max-width: 560px; margin: 0 auto; border: 1px solid #1f1f1f; border-radius: 12px; overflow: hidden;">
        <div style="padding: 20px 24px; border-bottom: 1px solid #1f1f1f;">
          <p style="font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; color: #E8FF47; margin: 0;">MUVET</p>
          <h1 style="font-size: 24px; line-height: 1.2; margin: 10px 0 0;">Nueva reservación confirmada</h1>
        </div>
        <div style="padding: 20px 24px;">
          <p style="margin: 0 0 12px; color: #d1d5db;">Se registró una nueva reservación en tu negocio:</p>
          <p style="margin: 0 0 8px;"><strong>Cliente:</strong> ${nombreSeguro}</p>
          <p style="margin: 0 0 8px;">
            <strong>Plan activo:</strong>
            <span style="display: inline-block; margin-left: 6px; background: #6B4FE8; color: #ffffff; border-radius: 999px; padding: 3px 10px; font-size: 12px; font-weight: 700;">
              ${planSeguro}
            </span>
          </p>
          <p style="margin: 0 0 8px;"><strong>Fecha:</strong> ${fechaSegura}</p>
          <p style="margin: 0 0 8px;"><strong>Hora:</strong> ${horaSegura}</p>
          <p style="margin: 0 0 8px;"><strong>Clase / servicio:</strong> ${tipoServicioSeguro}</p>
          ${tieneLesiones ? `
            <div style="margin-top: 14px; border: 1px solid #E8FF47; background: rgba(232,255,71,0.12); border-radius: 8px; padding: 10px;">
              <p style="margin: 0; color: #E8FF47; font-weight: 700;">Este cliente tiene lesiones registradas</p>
            </div>
          ` : ''}
          <div style="margin-top: 18px;">
            <a href="https://muvet.mx/negocio/dashboard" style="display: inline-block; background: #E8FF47; color: #0A0A0A; text-decoration: none; font-weight: 800; padding: 10px 14px; border-radius: 8px;">
              Ir al panel del negocio
            </a>
          </div>
        </div>
      </div>
    </div>
  `
}
async function enviarEmailConfirmacionReserva({
  email,
  nombreUsuario,
  negocioNombre,
  fecha,
  hora,
  tipoClase,
  nombreCoach,
}: {
  email: string | null
  nombreUsuario: string
  negocioNombre: string
  fecha: string
  hora: string
  tipoClase: string | null
  nombreCoach: string | null
}) {
  if (!email) return

  const resendApiKey = process.env.RESEND_API_KEY
  const fromEmail = getEmailFrom()
  if (!resendApiKey) return

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: 'Confirmación de reservación — MUVET',
        html: plantillaConfirmacionReserva({
          nombreUsuario,
          negocioNombre,
          fecha,
          hora,
          tipoClase,
          nombreCoach,
        }),
      }),
    })

    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      console.warn('[POST /api/reservaciones] No se pudo enviar email de confirmación', payload)
    }
  } catch (error) {
    console.warn('[POST /api/reservaciones] Error enviando email de confirmación', error)
  }
}

async function enviarEmailNuevaReservacionNegocio({
  email,
  nombreUsuario,
  planUsuario,
  fecha,
  hora,
  tipoServicio,
  tieneLesiones,
}: {
  email: string | null
  nombreUsuario: string
  planUsuario: 'basico' | 'plus' | 'total'
  fecha: string
  hora: string
  tipoServicio: string
  tieneLesiones: boolean
}) {
  if (!email) return

  const resendApiKey = process.env.RESEND_API_KEY
  const fromEmail = getEmailFrom()
  if (!resendApiKey) return

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [email],
        subject: `Nueva reservación MUVET — ${nombreUsuario} — ${hora}`,
        html: plantillaNuevaReservacionNegocio({
          nombreUsuario,
          planUsuario,
          fecha,
          hora,
          tipoServicio,
          tieneLesiones,
        }),
      }),
    })

    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      console.warn('[POST /api/reservaciones] No se pudo enviar email al negocio', payload)
    }
  } catch (error) {
    console.warn('[POST /api/reservaciones] Error enviando email al negocio', error)
  }
}
function admin() {
  return createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

// GET /api/reservaciones — reservaciones del usuario autenticado
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 })

  const now_ms = Date.now()
  const db = admin()

  const { data: dataJoin, error: errorJoin } = await db
    .from('reservaciones')
    .select(`
      id, fecha, estado, created_at, horario_id,
      horarios (
        id, dia_semana, hora_inicio, hora_fin, capacidad_total, tipo_clase, nombre_coach,
        negocios ( id, nombre, categoria, direccion )
      )
    `)
    .eq('user_id', user.id)
    .order('fecha', { ascending: true })
    .order('created_at', { ascending: true })

  if (!errorJoin) {
    const reservacionesJoin = (dataJoin ?? []).sort((a, b) => {
      const horarioA = Array.isArray(a.horarios) ? a.horarios[0] : a.horarios
      const horarioB = Array.isArray(b.horarios) ? b.horarios[0] : b.horarios
      const keyA = `${a.fecha}T${horarioA?.hora_inicio ?? '23:59:59'}`
      const keyB = `${b.fecha}T${horarioB?.hora_inicio ?? '23:59:59'}`
      return keyA.localeCompare(keyB)
    })
    return NextResponse.json({ reservaciones: reservacionesJoin, now_ms })
  }

  console.warn('[GET /api/reservaciones] fallback sin join', errorJoin)

  const { data: reservacionesBase, error: reservacionesBaseError } = await db
    .from('reservaciones')
    .select('id, fecha, estado, created_at, horario_id')
    .eq('user_id', user.id)
    .order('fecha', { ascending: true })
    .order('created_at', { ascending: true })

  if (reservacionesBaseError) {
    console.error('[GET /api/reservaciones] fallback base', reservacionesBaseError)
    return NextResponse.json({ error: reservacionesBaseError.message }, { status: 500 })
  }

  const horarioIds = Array.from(new Set(
    (reservacionesBase ?? [])
      .map((reserva) => reserva.horario_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
  ))

  const horariosMap = new Map<string, {
    id: string
    dia_semana: string
    hora_inicio: string
    hora_fin: string
    capacidad_total: number | null
    tipo_clase: string | null
    nombre_coach: string | null
    negocios: { id: string; nombre: string; categoria: string | null; direccion: string | null } | null
  }>()

  if (horarioIds.length > 0) {
    const { data: horariosJoin, error: horariosJoinError } = await db
      .from('horarios')
      .select(`
        id, dia_semana, hora_inicio, hora_fin, capacidad_total, tipo_clase, nombre_coach, negocio_id,
        negocios ( id, nombre, categoria, direccion )
      `)
      .in('id', horarioIds)

    if (!horariosJoinError) {
      for (const horario of horariosJoin ?? []) {
        const negocio = Array.isArray(horario.negocios) ? horario.negocios[0] : horario.negocios
        horariosMap.set(horario.id, {
          id: horario.id,
          dia_semana: horario.dia_semana,
          hora_inicio: horario.hora_inicio,
          hora_fin: horario.hora_fin,
          capacidad_total: typeof horario.capacidad_total === 'number' ? horario.capacidad_total : null,
          tipo_clase: typeof horario.tipo_clase === 'string' ? horario.tipo_clase : null,
          nombre_coach: typeof horario.nombre_coach === 'string' ? horario.nombre_coach : null,
          negocios: negocio
            ? {
              id: negocio.id,
              nombre: negocio.nombre,
              categoria: typeof negocio.categoria === 'string' ? negocio.categoria : null,
              direccion: typeof negocio.direccion === 'string' ? negocio.direccion : null,
            }
            : null,
        })
      }
    } else {
      const { data: horariosBase, error: horariosBaseError } = await db
        .from('horarios')
        .select('id, dia_semana, hora_inicio, hora_fin, capacidad_total, tipo_clase, nombre_coach, negocio_id')
        .in('id', horarioIds)

      if (horariosBaseError) {
        console.error('[GET /api/reservaciones] fallback horarios', horariosBaseError)
        return NextResponse.json({ error: horariosBaseError.message }, { status: 500 })
      }

      const negocioIds = Array.from(new Set(
        (horariosBase ?? [])
          .map((horario) => horario.negocio_id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      ))

      const negociosMap = new Map<string, { id: string; nombre: string; categoria: string | null; direccion: string | null }>()
      if (negocioIds.length > 0) {
        const { data: negocios, error: negociosError } = await db
          .from('negocios')
          .select('id, nombre, categoria, direccion')
          .in('id', negocioIds)

        if (negociosError) {
          console.error('[GET /api/reservaciones] fallback negocios', negociosError)
          return NextResponse.json({ error: negociosError.message }, { status: 500 })
        }

        for (const negocio of negocios ?? []) {
          negociosMap.set(negocio.id, {
            id: negocio.id,
            nombre: negocio.nombre,
            categoria: typeof negocio.categoria === 'string' ? negocio.categoria : null,
            direccion: typeof negocio.direccion === 'string' ? negocio.direccion : null,
          })
        }
      }

      for (const horario of horariosBase ?? []) {
        const negocio = typeof horario.negocio_id === 'string' ? (negociosMap.get(horario.negocio_id) ?? null) : null
        horariosMap.set(horario.id, {
          id: horario.id,
          dia_semana: horario.dia_semana,
          hora_inicio: horario.hora_inicio,
          hora_fin: horario.hora_fin,
          capacidad_total: typeof horario.capacidad_total === 'number' ? horario.capacidad_total : null,
          tipo_clase: typeof horario.tipo_clase === 'string' ? horario.tipo_clase : null,
          nombre_coach: typeof horario.nombre_coach === 'string' ? horario.nombre_coach : null,
          negocios: negocio,
        })
      }
    }
  }

  const reservaciones = (reservacionesBase ?? [])
    .map((reserva) => ({
      ...reserva,
      horarios: typeof reserva.horario_id === 'string'
        ? (horariosMap.get(reserva.horario_id) ?? null)
        : null,
    }))
    .sort((a, b) => {
      const horarioA = Array.isArray(a.horarios) ? a.horarios[0] : a.horarios
      const horarioB = Array.isArray(b.horarios) ? b.horarios[0] : b.horarios
      const keyA = `${a.fecha}T${horarioA?.hora_inicio ?? '23:59:59'}`
      const keyB = `${b.fecha}T${horarioB?.hora_inicio ?? '23:59:59'}`
      return keyA.localeCompare(keyB)
    })

  return NextResponse.json({ reservaciones, now_ms, fallback: true })
}

// POST /api/reservaciones — crear reservación
export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json(
      { error: 'Debes iniciar sesión y activar un plan para reservar.' },
      { status: 401 }
    )
  }

  const body = await request.json().catch(() => ({}))
  const { horario_id, fecha, servicio_id, negocio_id } = body as {
    horario_id?: string
    fecha?: string
    servicio_id?: string
    negocio_id?: string
  }

  if (!fecha || (!horario_id && !negocio_id)) {
    return NextResponse.json({ error: 'fecha y (horario_id o negocio_id) son requeridos' }, { status: 400 })
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    return NextResponse.json({ error: 'Formato de fecha inválido (YYYY-MM-DD)' }, { status: 400 })
  }

  const diaSolicitado = diaSemanaDesdeFecha(fecha)
  if (!diaSolicitado) {
    return NextResponse.json({ error: 'Fecha inválida' }, { status: 400 })
  }

  const db = admin()

  // Reserva con horario (clases, gym, wellness). Los restaurantes llegan sin horario_id.
  let horario: HorarioReserva | null = null
  if (horario_id) {
    const { data, error: hError } = await db
      .from('horarios')
      .select(COLUMNAS_HORARIO)
      .eq('id', horario_id)
      .single<HorarioReserva>()

    if (hError || !data) {
      return NextResponse.json({ error: 'Horario no encontrado' }, { status: 404 })
    }
    if (!data.activo) {
      return NextResponse.json({ error: 'Horario no disponible' }, { status: 400 })
    }
    if (data.dia_semana !== diaSolicitado) {
      return NextResponse.json(
        { error: 'Este horario no corresponde al día seleccionado' },
        { status: 400 }
      )
    }
    horario = data
  }

  const negocioIdObjetivo = horario?.negocio_id ?? (typeof negocio_id === 'string' ? negocio_id.trim() : '')
  if (!negocioIdObjetivo) {
    return NextResponse.json({ error: 'No se pudo identificar el negocio de la reservación' }, { status: 400 })
  }

  const { data: negocioContexto, error: negocioContextoError } = await db
    .from('negocios')
    .select('nombre, categoria, nivel, plan_requerido, ciudad')
    .eq('id', negocioIdObjetivo)
    .maybeSingle<{
      nombre: string
      categoria: string
      nivel?: 'basico' | 'plus' | 'total' | null
      plan_requerido?: 'basico' | 'plus' | 'total' | null
      ciudad?: string | null
    }>()

  if (negocioContextoError || !negocioContexto) {
    return NextResponse.json({ error: 'No se pudo validar el negocio de la reservación' }, { status: 400 })
  }

  const categoriaNegocio = normalizarCategoriaNegocio(negocioContexto.categoria)
  const esRestaurante = categoriaNegocio === 'restaurante'
  const esWellness = categoriaNegocio === 'estetica'

  if (!horario) {
    if (!esRestaurante) {
      return NextResponse.json(
        { error: 'Selecciona un horario para reservar en este negocio' },
        { status: 400 }
      )
    }
    horario = await obtenerOCrearHorarioRestaurante(db, negocioIdObjetivo, diaSolicitado)
    if (!horario) {
      return NextResponse.json(
        { error: 'No se pudo preparar la reservación de este restaurante' },
        { status: 500 }
      )
    }
  }

  // El servidor corre en UTC: sin esto, después de las 18:00 hora del centro "hoy" ya es
  // mañana y reservar para hoy se rechazaba como fecha pasada.
  const hoyNegocio = fechaHoyEnCiudad(negocioContexto.ciudad)
  if (fecha < hoyNegocio) {
    return NextResponse.json({ error: 'No puedes reservar fechas pasadas' }, { status: 400 })
  }

  if (esRestaurante) {
    if (fecha !== hoyNegocio && fecha !== fechaHoyEnCiudad(negocioContexto.ciudad, 1)) {
      return NextResponse.json(
        { error: 'En restaurantes solo puedes reservar para hoy o para mañana' },
        { status: 400 }
      )
    }
  } else {
    // Comparación en la zona del negocio (wall-clock), no en la del servidor.
    const { fecha: fechaZona, hora: horaZona } = partesEnZona(zonaHorariaPorCiudad(negocioContexto.ciudad))
    if (`${fechaZona}T${horaZona}` >= `${fecha}T${horario.hora_inicio}`) {
      return NextResponse.json(
        { error: 'Ya no puedes reservar esta clase. Las reservaciones cierran en punto de la hora de inicio.' },
        { status: 400 }
      )
    }
  }
  let servicioReservado: { id: string; nombre: string; precio_normal_mxn: number } | null = null

  if (esWellness) {
    const servicioId = typeof servicio_id === 'string' ? servicio_id.trim() : ''
    if (!servicioId) {
      return NextResponse.json({ error: 'Selecciona un servicio para reservar tu visita wellness' }, { status: 400 })
    }

    const { data: servicio, error: servicioError } = await db
      .from('negocio_servicios')
      .select('id, nombre, precio_normal_mxn, activo')
      .eq('id', servicioId)
      .eq('negocio_id', horario.negocio_id)
      .maybeSingle<{ id: string; nombre: string; precio_normal_mxn: number; activo: boolean }>()

    if (faltaRelacion(servicioError, 'negocio_servicios')) {
      return NextResponse.json(
        { error: 'Falta la tabla negocio_servicios. Ejecuta la migración 017 en Supabase.' },
        { status: 500 }
      )
    }

    if (servicioError || !servicio || !servicio.activo) {
      return NextResponse.json({ error: 'Servicio wellness inválido o inactivo' }, { status: 400 })
    }

    servicioReservado = {
      id: servicio.id,
      nombre: servicio.nombre,
      precio_normal_mxn: Math.max(Math.trunc(servicio.precio_normal_mxn ?? 0), 0),
    }
  }

  const { data: perfilUsuario, error: perfilUsuarioError } = await db
    .from('users')
    .select('plan_activo, plan, genero, fecha_inicio_ciclo, fecha_fin_plan, creditos_extra, reservas_suspendidas_hasta')
    .eq('id', user.id)
    .maybeSingle<{
      plan_activo: boolean
      plan: string | null
      genero: GeneroPerfil | null
      fecha_inicio_ciclo: string | null
      fecha_fin_plan: string | null
      creditos_extra: number | null
      reservas_suspendidas_hasta: string | null
    }>()

  if (faltaColumna(perfilUsuarioError, 'fecha_inicio_ciclo')) {
    return NextResponse.json(
      { error: 'Falta la columna users.fecha_inicio_ciclo. Ejecuta la migración 019 en Supabase.' },
      { status: 500 }
    )
  }

  if (perfilUsuarioError) {
    if (faltaColumna(perfilUsuarioError, 'creditos_extra')) {
      return NextResponse.json(
        { error: 'Falta la columna users.creditos_extra. Ejecuta la migración 020 en Supabase.' },
        { status: 500 }
      )
    }
    return NextResponse.json({ error: 'No se pudo validar tu membresía' }, { status: 500 })
  }

  if (!perfilUsuario?.plan_activo || !normalizarPlan(perfilUsuario.plan ?? null)) {
    return NextResponse.json({ error: 'Necesitas una membresía activa para reservar' }, { status: 403 })
  }

  const errorGenero = validarGeneroClase(
    perfilUsuario.genero ?? null,
    (horario as { tipo_clase_genero?: TipoClaseGenero | null }).tipo_clase_genero ?? null,
  )
  if (errorGenero) {
    return NextResponse.json({ error: errorGenero }, { status: 403 })
  }
  if (perfilUsuario.reservas_suspendidas_hasta) {
    const fechaSuspension = new Date(perfilUsuario.reservas_suspendidas_hasta)
    if (!Number.isNaN(fechaSuspension.getTime()) && fechaSuspension.getTime() > Date.now()) {
      return NextResponse.json(
        {
          error: `Tu acceso a reservas está suspendido hasta ${fechaSuspension.toLocaleString('es-MX')}.`,
        },
        { status: 403 }
      )
    }
  }

  if (planExpirado(perfilUsuario.fecha_fin_plan)) {
    await db
      .from('users')
      .update({ plan_activo: false })
      .eq('id', user.id)
    return NextResponse.json({ error: 'Tu membresía está expirada' }, { status: 403 })
  }

  const planUsuario = normalizarPlan(perfilUsuario.plan ?? null) ?? 'basico'
  const nivelNegocio = negocioContexto.nivel === 'plus' || negocioContexto.nivel === 'total'
    ? negocioContexto.nivel
    : negocioContexto.plan_requerido === 'plus' || negocioContexto.plan_requerido === 'total'
      ? negocioContexto.plan_requerido
    : 'basico'
  if (!puedeReservarConPlan(planUsuario, nivelNegocio)) {
    return NextResponse.json(
      { error: nivelNegocio === 'plus' ? 'Este lugar requiere plan Plus' : 'Este lugar requiere plan Total' },
      { status: 403 }
    )
  }
  const ciclo = resolverVentanaCiclo({
    fechaInicioCiclo: perfilUsuario.fecha_inicio_ciclo,
    fechaFinPlan: perfilUsuario.fecha_fin_plan,
  })

  if (!perfilUsuario.fecha_inicio_ciclo || !perfilUsuario.fecha_fin_plan) {
    const actualizacionCiclo: Record<string, string> = {}
    if (!perfilUsuario.fecha_inicio_ciclo) {
      actualizacionCiclo.fecha_inicio_ciclo = ciclo.inicio.toISOString()
    }
    if (!perfilUsuario.fecha_fin_plan) {
      actualizacionCiclo.fecha_fin_plan = ciclo.fin.toISOString()
    }
    if (Object.keys(actualizacionCiclo).length > 0) {
      await db
        .from('users')
        .update(actualizacionCiclo)
        .eq('id', user.id)
    }
  }

  const fechaInicioCicloIso = ciclo.inicio.toISOString().slice(0, 10)
  const fechaFinCicloIso = ciclo.fin.toISOString().slice(0, 10)
  const { data: reservacionesCiclo, error: reservacionesCicloError } = await db
    .from('reservaciones')
    .select('horarios!inner(tipo_servicio, negocio_id)')
    .eq('user_id', user.id)
    .in('estado', ['confirmada', 'completada'])
    .gte('fecha', fechaInicioCicloIso)
    .lt('fecha', fechaFinCicloIso)

  if (reservacionesCicloError) {
    return NextResponse.json({ error: 'No se pudieron validar tus créditos del ciclo' }, { status: 500 })
  }

  let creditosUsadosCiclo = 0
  let reservacionesLugarCiclo = 0
  for (const reservacion of (reservacionesCiclo ?? []) as ReservacionCiclo[]) {
    const horarioReservacion = obtenerHorarioRelacionado(reservacion.horarios)
    creditosUsadosCiclo += costoCreditoPorTipoServicio(horarioReservacion?.tipo_servicio)
    if (horarioReservacion?.negocio_id === horario.negocio_id) {
      reservacionesLugarCiclo += 1
    }
  }

  const creditosPlan = CREDITOS_POR_PLAN[planUsuario]
  const creditosExtra = Math.max(Math.trunc(perfilUsuario.creditos_extra ?? 0), 0)
  const creditosTotales = creditosPlan + creditosExtra
  const costoReservacionActual = costoCreditoPorTipoServicio((horario as { tipo_servicio?: string | null }).tipo_servicio)

  if ((creditosUsadosCiclo + costoReservacionActual) > creditosTotales) {
    return NextResponse.json(
      { error: 'No tienes créditos suficientes para esta reservación' },
      { status: 400 }
    )
  }

  const limitesPorLugar = { basico: 3, plus: 6, total: 10 } as const
  const limitePorLugar = limitesPorLugar[planUsuario]
  if (reservacionesLugarCiclo >= limitePorLugar) {
    return NextResponse.json(
      { error: `Has alcanzado el límite de visitas en este lugar para tu plan [${etiquetaPlan(planUsuario)}]` },
      { status: 400 }
    )
  }
  const { data: reservacionExistente, error: reservacionExistenteError } = await db
    .from('reservaciones')
    .select('id')
    .eq('user_id', user.id)
    .eq('horario_id', horario.id)
    .eq('fecha', fecha)
    .eq('estado', 'confirmada')
    .limit(1)

  if (reservacionExistenteError) {
    return NextResponse.json({ error: 'No se pudo validar si ya existe la reservación' }, { status: 500 })
  }

  if ((reservacionExistente ?? []).length > 0) {
    return NextResponse.json(
      { error: esRestaurante ? 'Ya tienes una reservación para ese día aquí' : 'Ya tienes una reservación en este horario' },
      { status: 409 }
    )
  }

  // Los restaurantes dan acceso por día, sin cupo por horario.
  const capacidadTotal = typeof horario.capacidad_total === 'number' ? horario.capacidad_total : null
  if (!esRestaurante && capacidadTotal !== null) {
    const { count } = await db
      .from('reservaciones')
      .select('id', { count: 'exact', head: true })
      .eq('horario_id', horario.id)
      .eq('fecha', fecha)
      .eq('estado', 'confirmada')

    if ((count ?? 0) >= capacidadTotal) {
      return NextResponse.json({ error: 'No hay spots disponibles' }, { status: 409 })
    }
  }

  // Crear reservación
  const { data: nueva, error: iError } = await db
    .from('reservaciones')
    .insert({
      user_id: user.id,
      horario_id: horario.id,
      fecha,
      estado: 'confirmada',
      servicio_id: servicioReservado?.id ?? null,
      servicio_nombre: servicioReservado?.nombre ?? null,
      servicio_precio_normal_mxn: servicioReservado?.precio_normal_mxn ?? null,
    })
    .select('id, fecha, estado')
    .single()

  if (iError) {
    if (
      faltaColumna(iError, 'servicio_id')
      || faltaColumna(iError, 'servicio_nombre')
      || faltaColumna(iError, 'servicio_precio_normal_mxn')
    ) {
      return NextResponse.json(
        { error: 'Faltan columnas de servicio en reservaciones. Ejecuta la migración 017 en Supabase.' },
        { status: 500 }
      )
    }
    if (iError.code === '23505') {
      return NextResponse.json({ error: 'Ya tienes una reservación en este horario' }, { status: 409 })
    }
    console.error('[POST /api/reservaciones]', iError)
    return NextResponse.json({ error: iError.message }, { status: 500 })
  }

  let negocioNombre = 'negocio'
  let negocioEmail: string | null = null
  if (typeof horario.negocio_id === 'string') {
    const consultasNegocio = [
      'nombre, email_contacto',
      'nombre, contacto_email',
      'nombre, email',
      'nombre',
    ] as const

    for (const select of consultasNegocio) {
      const { data, error } = await db
        .from('negocios')
        .select(select)
        .eq('id', horario.negocio_id)
        .maybeSingle<Record<string, unknown>>()

      if (error) continue
      if (data) {
        negocioNombre = typeof data.nombre === 'string' ? data.nombre : 'negocio'
        const emailContacto = typeof data.email_contacto === 'string' ? data.email_contacto.trim() : ''
        const contactoEmail = typeof data.contacto_email === 'string' ? data.contacto_email.trim() : ''
        const emailNegocio = typeof data.email === 'string' ? data.email.trim() : ''
        negocioEmail = emailNegocio || contactoEmail || emailContacto || null
        break
      }
    }
  }

  let usuarioData: { nombre: string; email: string | null; lesiones?: string | null } | null = null
  const usuarioConLesiones = await db
    .from('users')
    .select('nombre, email, lesiones')
    .eq('id', user.id)
    .maybeSingle<{ nombre: string; email: string | null; lesiones: string | null }>()

  if (!usuarioConLesiones.error) {
    usuarioData = usuarioConLesiones.data
  } else if (faltaColumna(usuarioConLesiones.error, 'lesiones')) {
    const usuarioSinLesiones = await db
      .from('users')
      .select('nombre, email')
      .eq('id', user.id)
      .maybeSingle<{ nombre: string; email: string | null }>()
    usuarioData = usuarioSinLesiones.data
  }

  const usuarioNombre = usuarioData?.nombre ?? user.email?.split('@')[0] ?? 'Usuario'
  const usuarioEmail = usuarioData?.email ?? user.email ?? null
  const tieneLesiones = typeof usuarioData?.lesiones === 'string' && usuarioData.lesiones.trim().length > 0
  const hora = esRestaurante ? 'Todo el día' : formatHora(horario.hora_inicio)
  const nombreCoach = esRestaurante ? null : normalizarTextoOpcional(horario.nombre_coach)
  const tipoClase = esRestaurante ? null : normalizarTextoOpcional(horario.tipo_clase)
  const tipoServicio = esRestaurante
    ? 'Acceso al restaurante'
    : (servicioReservado?.nombre ?? tipoClase ?? 'Clase')

  if (typeof horario.negocio_id === 'string') {
    const staffIds = await obtenerStaffIdsPorNegocio(horario.negocio_id)
    if (staffIds.length > 0) {
      const payloadStaff = {
        title: 'Nueva reservación',
        body: `${usuarioNombre} · ${hora} · ${tipoServicio}`,
        url: '/negocio/dashboard',
      }
      console.log('[POST /api/reservaciones] Preparando push staff', {
        negocioId: horario.negocio_id,
        staffIds,
        payload: payloadStaff,
      })
      await enviarPushAUsuarios(
        staffIds,
        payloadStaff
      )
    } else {
      console.log('[POST /api/reservaciones] No se encontraron staffIds para push', {
        negocioId: horario.negocio_id,
      })
    }
  }

  await enviarEmailConfirmacionReserva({
    email: usuarioEmail,
    nombreUsuario: usuarioNombre,
    negocioNombre,
    fecha,
    hora,
    tipoClase,
    nombreCoach,
  })

  await enviarEmailNuevaReservacionNegocio({
    email: negocioEmail,
    nombreUsuario: usuarioNombre,
    planUsuario,
    fecha,
    hora,
    tipoServicio,
    tieneLesiones,
  })

  return NextResponse.json({ reservacion: nueva }, { status: 201 })
}
