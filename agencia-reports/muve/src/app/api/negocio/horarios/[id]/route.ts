import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as createAdmin } from '@supabase/supabase-js'
import { fechaHoyEnCiudad } from '@/lib/fechas'
import type { DiaSemana } from '@/types'

function admin() {
  return createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

type AccesoHorario =
  | { ok: true; negocioId: string; ciudad: string | null }
  | { ok: false; response: NextResponse }

/**
 * Resuelve quién pide la operación y a qué negocio pertenece el horario. Un staff solo
 * puede tocar los horarios de SU negocio; el admin, los de cualquiera.
 */
async function autorizarSobreHorario(
  db: ReturnType<typeof admin>,
  horarioId: string
): Promise<AccesoHorario> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    return { ok: false, response: NextResponse.json({ error: 'No autenticado' }, { status: 401 }) }
  }

  const { data: perfil } = await db
    .from('users')
    .select('rol, negocio_id')
    .eq('id', user.id)
    .single<{ rol: string; negocio_id: string | null }>()

  if (!perfil || !['staff', 'admin'].includes(perfil.rol)) {
    return { ok: false, response: NextResponse.json({ error: 'Sin permisos' }, { status: 403 }) }
  }

  const { data: horario } = await db
    .from('horarios')
    .select('id, negocio_id, negocios(ciudad)')
    .eq('id', horarioId)
    .maybeSingle<{ id: string; negocio_id: string; negocios: { ciudad: string | null } | { ciudad: string | null }[] | null }>()

  if (!horario) {
    return { ok: false, response: NextResponse.json({ error: 'Horario no encontrado' }, { status: 404 }) }
  }

  if (perfil.rol === 'staff' && perfil.negocio_id !== horario.negocio_id) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Este horario no pertenece a tu negocio' }, { status: 403 }),
    }
  }

  const negocio = Array.isArray(horario.negocios) ? horario.negocios[0] : horario.negocios
  return { ok: true, negocioId: horario.negocio_id, ciudad: negocio?.ciudad ?? null }
}

function normalizarTextoOpcional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const limpio = value.trim()
  return limpio.length > 0 ? limpio : null
}

function esDiaSemana(value: unknown): value is DiaSemana {
  return (
    value === 'lunes'
    || value === 'martes'
    || value === 'miercoles'
    || value === 'jueves'
    || value === 'viernes'
    || value === 'sabado'
    || value === 'domingo'
  )
}

// PATCH /api/negocio/horarios/[id] — editar (activo, capacidad, coach, tipo de clase) — solo staff/admin
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const db = admin()
  const { id } = await params

  const acceso = await autorizarSobreHorario(db, id)
  if (!acceso.ok) return acceso.response

  const body = await request.json().catch(() => ({}))

  // Solo se pueden actualizar estos campos
  const updates: Record<string, unknown> = {}
  if (typeof body.hora_inicio === 'string' && body.hora_inicio.trim().length > 0) {
    updates.hora_inicio = body.hora_inicio.trim()
  }
  if (typeof body.hora_fin === 'string' && body.hora_fin.trim().length > 0) {
    updates.hora_fin = body.hora_fin.trim()
  }
  if (esDiaSemana(body.dia_semana)) {
    updates.dia_semana = body.dia_semana
  }
  if (typeof body.activo === 'boolean') updates.activo = body.activo
  if (typeof body.capacidad_total === 'number' && Number.isFinite(body.capacidad_total)) {
    const capacidad = Math.trunc(body.capacidad_total)
    if (capacidad < 1) {
      return NextResponse.json({ error: 'capacidad_total debe ser mayor a 0' }, { status: 400 })
    }
    updates.capacidad_total = capacidad
  } else if (typeof body.capacidad_total === 'string' && body.capacidad_total.trim().length > 0) {
    const parsed = Number.parseInt(body.capacidad_total, 10)
    if (!Number.isFinite(parsed) || parsed < 1) {
      return NextResponse.json({ error: 'capacidad_total debe ser mayor a 0' }, { status: 400 })
    }
    updates.capacidad_total = parsed
  }
  if ('nombre_coach' in body) updates.nombre_coach = normalizarTextoOpcional(body.nombre_coach)
  if ('tipo_clase' in body) updates.tipo_clase = normalizarTextoOpcional(body.tipo_clase)

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: 'Nada que actualizar' }, { status: 400 })
  }

  if (typeof updates.hora_inicio === 'string' || typeof updates.hora_fin === 'string') {
    const { data: horarioActual, error: horarioActualError } = await db
      .from('horarios')
      .select('hora_inicio, hora_fin')
      .eq('id', id)
      .maybeSingle<{ hora_inicio: string; hora_fin: string }>()

    if (horarioActualError || !horarioActual) {
      return NextResponse.json({ error: 'Horario no encontrado' }, { status: 404 })
    }

    const horaInicioFinal = typeof updates.hora_inicio === 'string'
      ? updates.hora_inicio
      : horarioActual.hora_inicio
    const horaFinFinal = typeof updates.hora_fin === 'string'
      ? updates.hora_fin
      : horarioActual.hora_fin

    if (horaInicioFinal >= horaFinFinal) {
      return NextResponse.json({ error: 'hora_fin debe ser mayor a hora_inicio' }, { status: 400 })
    }
  }

  const { data, error } = await db
    .from('horarios')
    .update(updates)
    .eq('id', id)
    .eq('negocio_id', acceso.negocioId)
    .select('*')
    .single()

  if (error) {
    console.error('[PATCH /api/negocio/horarios/id]', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ horario: data })
}

// DELETE /api/negocio/horarios/[id] — staff de su propio negocio, o admin
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const db = admin()
  const { id } = await params

  const acceso = await autorizarSobreHorario(db, id)
  if (!acceso.ok) return acceso.response

  // Borrar un horario arrastra sus reservaciones (FK on delete cascade), así que no se
  // puede eliminar si todavía hay gente con una reserva activa de hoy en adelante.
  const hoy = fechaHoyEnCiudad(acceso.ciudad)
  const { count, error: reservacionesError } = await db
    .from('reservaciones')
    .select('id', { count: 'exact', head: true })
    .eq('horario_id', id)
    .eq('estado', 'confirmada')
    .gte('fecha', hoy)

  if (reservacionesError) {
    return NextResponse.json(
      { error: 'No se pudieron verificar las reservaciones de este horario' },
      { status: 500 }
    )
  }

  if ((count ?? 0) > 0) {
    return NextResponse.json(
      {
        error: 'No puedes eliminar este horario porque tiene reservaciones activas. Desactívalo para que no acepte nuevas reservas.',
        reservaciones_activas: count,
      },
      { status: 409 }
    )
  }

  const { error } = await db
    .from('horarios')
    .delete()
    .eq('id', id)
    .eq('negocio_id', acceso.negocioId)

  if (error) {
    console.error('[DELETE /api/negocio/horarios/id]', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
