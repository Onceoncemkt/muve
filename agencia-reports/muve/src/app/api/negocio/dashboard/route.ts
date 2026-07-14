import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createClient as createAdmin } from '@supabase/supabase-js'
import {
  normalizarCategoriaNegocio,
  normalizarPlan,
  resolverZonaNegocio,
  obtenerTarifasNegocioPorPlan,
} from '@/lib/planes'
import type { DiaSemana, PlanMembresia, Rol } from '@/types'

type Perfil = {
  rol: Rol
  negocio_id: string | null
}

function planTarifaParaVisita({
  categoria,
  zona,
  ciudad,
  planUsuario,
}: {
  categoria: string | null | undefined
  zona: string | null | undefined
  ciudad: string | null | undefined
  planUsuario: string | null | undefined
}) {
  const zonaNegocio = resolverZonaNegocio({ zona, ciudad })

  const categoriaNormalizada = normalizarCategoriaNegocio(categoria)
  if (
    categoriaNormalizada
    && (
      (zonaNegocio === 'zona1' && categoriaNormalizada !== 'clases')
      || (zonaNegocio === 'zona2' && ['gimnasio', 'estetica', 'restaurante'].includes(categoriaNormalizada))
    )
  ) {
    return 'basico'
  }
  const planNormalizado = normalizarPlan(planUsuario)
  if (planNormalizado) return planNormalizado

  return null
}

type NegocioDashboard = {
  id: string
  nombre: string
  ciudad: string
  zona?: string | null
  categoria: string
  imagen_url?: string | null
  instagram_handle?: string | null
  tiktok_handle?: string | null
  stripe_account_id?: string | null
  monto_maximo_visita?: number | null
  servicios_incluidos?: string | null
  plan_negocio?: string | null
}

type GananciasSemana = {
  visitas_por_plan: Record<PlanMembresia, number>
  total_por_plan: Record<PlanMembresia, number>
  total_a_cobrar: number
}

type GananciasHistoricoMes = {
  mes: string
  visitas: number
  total_ganado: number
}

type GananciasDashboard = {
  tarifas_por_plan: Record<PlanMembresia, number>
  semana: GananciasSemana
  historico_mensual: GananciasHistoricoMes[]
  nota: string
}

type VisitaGanancias = {
  fecha: string
  plan_usuario: string | null
}

type UsuarioCheckin = {
  id: string
  nombre: string
  email: string | null
}

type CheckinHoyDB = {
  id: string
  fecha: string
  user_id: string
  users: UsuarioCheckin | UsuarioCheckin[] | null
}

type CheckinHoyDashboard = {
  id: string
  fecha: string
  user_id: string
  usuario_nombre: string
  usuario_email: string | null
}

type ServicioNegocioDashboard = {
  id: string
  nombre: string
  precio_normal_mxn: number | null
}

type EstadoPagoDashboard = 'pagado' | 'pendiente'

type PagoSemanalDashboard = {
  periodo_inicio: string
  periodo_fin: string
  visitas_basico: number
  visitas_plus: number
  visitas_total: number
  total_mxn: number
  estado: EstadoPagoDashboard
  stripe_transfer_id: string | null
  created_at: string | null
}

type PagoNegocioDB = {
  periodo_inicio: string
  periodo_fin: string
  visitas_basico: number | null
  visitas_plus: number | null
  visitas_total: number | null
  total_mxn: number | null
  estado: string | null
  stripe_transfer_id: string | null
  created_at: string | null
}

type PagosDashboard = {
  historial_semanal: PagoSemanalDashboard[]
  proximo_pago_estimado: PagoSemanalDashboard
}
type RendimientoDiaDashboard = {
  dia_semana: DiaSemana
  reservaciones: number
  completadas: number
  no_show: number
  tasa_asistencia_pct: number
  ingreso_estimado_mxn: number
}
type RendimientoHoraDashboard = {
  hora_inicio: string
  reservaciones: number
  completadas: number
  no_show: number
  tasa_asistencia_pct: number
  ingreso_estimado_mxn: number
}
type InteligenciaDashboard = {
  periodo_dias: number
  roi_operativo_pct: number
  ingreso_promedio_visita_mxn: number
  ingreso_promedio_horario_activo_semana_mxn: number
  ingresos_mes_actual_mxn: number
  ingresos_mes_anterior_mxn: number
  crecimiento_mensual_pct: number | null
  rendimiento_por_dia: RendimientoDiaDashboard[]
  mejores_horas: RendimientoHoraDashboard[]
  recomendaciones: string[]
}
type ReservacionHistoricaDashboard = {
  fecha: string
  estado: string
  horarios: {
    hora_inicio: string
    dia_semana: DiaSemana
    negocio_id: string
  } | Array<{
    hora_inicio: string
    dia_semana: DiaSemana
    negocio_id: string
  }> | null
}

const PLANES_MEMBRESIA: PlanMembresia[] = ['basico', 'plus', 'total']
const NOTA_GANANCIAS = 'MUVET hace corte, y te paga el total acumulado cada semana'
const PERIODO_INTELIGENCIA_DIAS = 56
const ORDEN_DIAS: DiaSemana[] = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo']

function admin() {
  return createAdmin(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { autoRefreshToken: false, persistSession: false } }
  )
}

function hoyISO() {
  return new Date().toISOString().split('T')[0]
}

function validarFecha(fecha: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false
  const parsed = new Date(`${fecha}T00:00:00`)
  return !Number.isNaN(parsed.getTime())
}

function faltaColumna(error: { message?: string } | null | undefined, columna: string) {
  const message = error?.message?.toLowerCase() ?? ''
  return message.includes('column') && message.includes(columna.toLowerCase())
}

function faltaRelacion(error: { message?: string } | null | undefined, relacion: string) {
  const message = error?.message?.toLowerCase() ?? ''
  return message.includes(relacion.toLowerCase()) && message.includes('does not exist')
}

function normalizarHandle(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const limpio = value.trim().replace(/^@+/, '')
  return limpio.length > 0 ? limpio : null
}

function obtenerRelacion<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null
  return Array.isArray(value) ? (value[0] ?? null) : value
}

function inicioSemanaLocal(fecha: Date) {
  const inicio = new Date(fecha)
  inicio.setHours(0, 0, 0, 0)
  const diaSemana = inicio.getDay()
  const diferencia = diaSemana === 0 ? -6 : 1 - diaSemana
  inicio.setDate(inicio.getDate() + diferencia)
  return inicio
}

function finSemanaLocal(inicioSemana: Date) {
  const fin = new Date(inicioSemana)
  fin.setDate(fin.getDate() + 6)
  return fin
}

function formatoFechaISO(fecha: Date) {
  return fecha.toISOString().split('T')[0]
}

function recordPlanInicial() {
  return {
    basico: 0,
    plus: 0,
    total: 0,
  } satisfies Record<PlanMembresia, number>
}

function etiquetaMes(clave: string) {
  const [anio, mes] = clave.split('-').map(Number)
  const fecha = new Date(Date.UTC(anio, mes - 1, 1))
  const texto = fecha.toLocaleDateString('es-MX', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
  return texto.charAt(0).toUpperCase() + texto.slice(1)
}

function gananciasVacias(): GananciasDashboard {
  const tarifasPorPlan = obtenerTarifasNegocioPorPlan('clases')
  return {
    tarifas_por_plan: tarifasPorPlan,
    semana: {
      visitas_por_plan: recordPlanInicial(),
      total_por_plan: recordPlanInicial(),
      total_a_cobrar: 0,
    },
    historico_mensual: [],
    nota: NOTA_GANANCIAS,
  }
}

function estadoPagoDashboard(estado: string | null | undefined): EstadoPagoDashboard {
  return estado === 'completado' || estado === 'pagado'
    ? 'pagado'
    : 'pendiente'
}

function pagoSemanalVacio(periodoInicio: string, periodoFin: string): PagoSemanalDashboard {
  return {
    periodo_inicio: periodoInicio,
    periodo_fin: periodoFin,
    visitas_basico: 0,
    visitas_plus: 0,
    visitas_total: 0,
    total_mxn: 0,
    estado: 'pendiente',
    stripe_transfer_id: null,
    created_at: null,
  }
}

function pagosVacios(): PagosDashboard {
  const inicioSemana = inicioSemanaLocal(new Date())
  const finSemana = finSemanaLocal(inicioSemana)
  return {
    historial_semanal: [],
    proximo_pago_estimado: pagoSemanalVacio(
      formatoFechaISO(inicioSemana),
      formatoFechaISO(finSemana)
    ),
  }
}

function redondear(value: number, decimales = 2) {
  if (!Number.isFinite(value)) return 0
  const multiplicador = 10 ** decimales
  return Math.round(value * multiplicador) / multiplicador
}

function claveMesUTC(fecha: Date) {
  return `${fecha.getUTCFullYear()}-${String(fecha.getUTCMonth() + 1).padStart(2, '0')}`
}

function inteligenciaVacia(): InteligenciaDashboard {
  return {
    periodo_dias: PERIODO_INTELIGENCIA_DIAS,
    roi_operativo_pct: 0,
    ingreso_promedio_visita_mxn: 0,
    ingreso_promedio_horario_activo_semana_mxn: 0,
    ingresos_mes_actual_mxn: 0,
    ingresos_mes_anterior_mxn: 0,
    crecimiento_mensual_pct: null,
    rendimiento_por_dia: ORDEN_DIAS.map((dia) => ({
      dia_semana: dia,
      reservaciones: 0,
      completadas: 0,
      no_show: 0,
      tasa_asistencia_pct: 0,
      ingreso_estimado_mxn: 0,
    })),
    mejores_horas: [],
    recomendaciones: ['Aún no hay datos suficientes para recomendaciones de operación.'],
  }
}

export async function GET(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 })

  const db = admin()
  const { data: perfil } = await db
    .from('users')
    .select('rol, negocio_id')
    .eq('id', user.id)
    .single<Perfil>()

  if (!perfil || !['staff', 'admin'].includes(perfil.rol)) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 })
  }

  const { searchParams } = new URL(request.url)
  const negocioIdSolicitado = searchParams.get('negocio_id')
  const fecha = searchParams.get('fecha') ?? hoyISO()

  if (!validarFecha(fecha)) {
    return NextResponse.json({ error: 'fecha inválida' }, { status: 400 })
  }

  if (perfil.rol === 'staff' && !perfil.negocio_id) {
    return NextResponse.json({
      sin_negocio: true,
      fecha,
      checkins_hoy: [],
      servicios_disponibles: [],
      reservaciones: [],
      resumen: {
        reservaciones_hoy: 0,
        checkins_hoy: 0,
        horarios_activos: 0,
      },
      ganancias: gananciasVacias(),
      pagos: pagosVacios(),
      inteligencia: inteligenciaVacia(),
    })
  }

  if (perfil.rol === 'staff' && negocioIdSolicitado && negocioIdSolicitado !== perfil.negocio_id) {
    return NextResponse.json(
      { error: 'No puedes consultar datos de otro negocio' },
      { status: 403 }
    )
  }

  const negocioIdObjetivo = perfil.rol === 'staff'
    ? perfil.negocio_id
    : (negocioIdSolicitado ?? perfil.negocio_id)

  if (!negocioIdObjetivo) {
    return NextResponse.json(
      { error: 'negocio_id requerido para admin' },
      { status: 400 }
    )
  }

  const consultasNegocio = [
    { select: 'id, nombre, ciudad, zona, categoria, imagen_url, instagram_handle, tiktok_handle, stripe_account_id, monto_maximo_visita, servicios_incluidos, plan_negocio', incluyeZona: true, incluyeImagen: true, incluyeInstagram: true, incluyeTiktok: true, incluyeStripeAccountId: true, incluyeMontoMaximoVisita: true, incluyeServiciosIncluidos: true, incluyePlanNegocio: true },
    { select: 'id, nombre, ciudad, zona, categoria, imagen_url, instagram_handle, tiktok_handle, stripe_account_id, monto_maximo_visita, servicios_incluidos', incluyeZona: true, incluyeImagen: true, incluyeInstagram: true, incluyeTiktok: true, incluyeStripeAccountId: true, incluyeMontoMaximoVisita: true, incluyeServiciosIncluidos: true, incluyePlanNegocio: false },
    { select: 'id, nombre, ciudad, zona, categoria, imagen_url, instagram_handle, tiktok_handle, stripe_account_id, monto_maximo_visita', incluyeZona: true, incluyeImagen: true, incluyeInstagram: true, incluyeTiktok: true, incluyeStripeAccountId: true, incluyeMontoMaximoVisita: true, incluyeServiciosIncluidos: false, incluyePlanNegocio: false },
    { select: 'id, nombre, ciudad, zona, categoria, imagen_url, instagram_handle, tiktok_handle, stripe_account_id', incluyeZona: true, incluyeImagen: true, incluyeInstagram: true, incluyeTiktok: true, incluyeStripeAccountId: true, incluyeMontoMaximoVisita: false, incluyeServiciosIncluidos: false, incluyePlanNegocio: false },
    { select: 'id, nombre, ciudad, zona, categoria, imagen_url, instagram_handle, stripe_account_id', incluyeZona: true, incluyeImagen: true, incluyeInstagram: true, incluyeTiktok: false, incluyeStripeAccountId: true, incluyeMontoMaximoVisita: false, incluyeServiciosIncluidos: false, incluyePlanNegocio: false },
    { select: 'id, nombre, ciudad, zona, categoria, imagen_url, instagram_handle', incluyeZona: true, incluyeImagen: true, incluyeInstagram: true, incluyeTiktok: false, incluyeStripeAccountId: false, incluyeMontoMaximoVisita: false, incluyeServiciosIncluidos: false, incluyePlanNegocio: false },
    { select: 'id, nombre, ciudad, zona, categoria, imagen_url', incluyeZona: true, incluyeImagen: true, incluyeInstagram: false, incluyeTiktok: false, incluyeStripeAccountId: false, incluyeMontoMaximoVisita: false, incluyeServiciosIncluidos: false, incluyePlanNegocio: false },
    { select: 'id, nombre, ciudad, zona, categoria', incluyeZona: true, incluyeImagen: false, incluyeInstagram: false, incluyeTiktok: false, incluyeStripeAccountId: false, incluyeMontoMaximoVisita: false, incluyeServiciosIncluidos: false, incluyePlanNegocio: false },
    { select: 'id, nombre, ciudad, categoria', incluyeZona: false, incluyeImagen: false, incluyeInstagram: false, incluyeTiktok: false, incluyeStripeAccountId: false, incluyeMontoMaximoVisita: false, incluyeServiciosIncluidos: false, incluyePlanNegocio: false },
  ] as const

  let negocio: NegocioDashboard | null = null
  let negocioError: { message?: string } | null = null

  for (const consulta of consultasNegocio) {
    const resultado = await db
      .from('negocios')
      .select(consulta.select)
      .eq('id', negocioIdObjetivo)
      .maybeSingle<NegocioDashboard>()

    if (!resultado.error && resultado.data) {
      negocio = {
        id: resultado.data.id,
        nombre: resultado.data.nombre,
        ciudad: resultado.data.ciudad,
        zona: consulta.incluyeZona
          ? (typeof resultado.data.zona === 'string' ? resultado.data.zona : null)
          : null,
        categoria: resultado.data.categoria,
        imagen_url: consulta.incluyeImagen ? (resultado.data.imagen_url ?? null) : null,
        instagram_handle: consulta.incluyeInstagram ? (resultado.data.instagram_handle ?? null) : null,
        tiktok_handle: consulta.incluyeTiktok ? (resultado.data.tiktok_handle ?? null) : null,
        stripe_account_id: consulta.incluyeStripeAccountId ? (resultado.data.stripe_account_id ?? null) : null,
        monto_maximo_visita: consulta.incluyeMontoMaximoVisita
          ? (typeof resultado.data.monto_maximo_visita === 'number'
            ? Math.max(Math.trunc(resultado.data.monto_maximo_visita), 0)
            : 0)
          : null,
        servicios_incluidos: consulta.incluyeServiciosIncluidos
          ? (typeof resultado.data.servicios_incluidos === 'string'
            ? resultado.data.servicios_incluidos
            : null)
          : null,
        plan_negocio: consulta.incluyePlanNegocio
          ? (typeof resultado.data.plan_negocio === 'string' ? resultado.data.plan_negocio : null)
          : null,
      }
      negocioError = null
      break
    }

    negocioError = resultado.error
    const errorPorColumnaOpcional = (
      (consulta.incluyeImagen && faltaColumna(resultado.error, 'imagen_url'))
      || (consulta.incluyeInstagram && faltaColumna(resultado.error, 'instagram_handle'))
      || (consulta.incluyeTiktok && faltaColumna(resultado.error, 'tiktok_handle'))
      || (consulta.incluyeZona && faltaColumna(resultado.error, 'zona'))
      || (consulta.incluyeStripeAccountId && faltaColumna(resultado.error, 'stripe_account_id'))
      || (consulta.incluyeMontoMaximoVisita && faltaColumna(resultado.error, 'monto_maximo_visita'))
      || (consulta.incluyeServiciosIncluidos && faltaColumna(resultado.error, 'servicios_incluidos'))
      || (consulta.incluyePlanNegocio && faltaColumna(resultado.error, 'plan_negocio'))
    )
    if (!errorPorColumnaOpcional) break
  }

  if (negocioError || !negocio) {
    return NextResponse.json({ error: 'Negocio no encontrado' }, { status: 404 })
  }

  const categoriaNegocioNormalizada = normalizarCategoriaNegocio(negocio.categoria)
  let serviciosDisponibles: Array<{ id: string; nombre: string; precio_normal_mxn: number }> = []
  const serviciosResult = await db
    .from('negocio_servicios')
    .select('id, nombre, precio_normal_mxn')
    .eq('negocio_id', negocioIdObjetivo)
    .eq('activo', true)
    .order('created_at', { ascending: true })
    .returns<ServicioNegocioDashboard[]>()

  if (!serviciosResult.error) {
    serviciosDisponibles = (serviciosResult.data ?? []).map((servicio) => ({
      id: servicio.id,
      nombre: servicio.nombre,
      precio_normal_mxn: typeof servicio.precio_normal_mxn === 'number'
        ? Math.max(Math.trunc(servicio.precio_normal_mxn), 0)
        : 0,
    }))
  } else if (!faltaRelacion(serviciosResult.error, 'negocio_servicios')) {
    return NextResponse.json(
      { error: serviciosResult.error.message ?? 'Error al cargar servicios disponibles' },
      { status: 500 }
    )
  }
  const categoriaParaDashboard = (
    categoriaNegocioNormalizada === 'estetica'
    || serviciosDisponibles.length > 0
  )
    ? 'estetica'
    : negocio.categoria
  if (categoriaParaDashboard === 'estetica' && negocio.categoria !== 'estetica') {
    negocio = {
      ...negocio,
      categoria: 'estetica',
    }
  }

  const inicioDiaCheckins = `${fecha}T00:00:00`
  const fechaSiguiente = new Date(`${fecha}T00:00:00`)
  fechaSiguiente.setDate(fechaSiguiente.getDate() + 1)
  const finDiaCheckins = `${formatoFechaISO(fechaSiguiente)}T00:00:00`

  const [
    { data: reservaciones, error: reservacionesError },
    { count: horariosActivos, error: horariosError },
    { data: checkinsHoyRaw, error: checkinsError },
  ] = await Promise.all([
    db
      .from('reservaciones')
      .select(`
        id, fecha, estado, created_at, servicio_id, servicio_nombre,
        users ( id, nombre, email, plan ),
        horarios!inner ( id, dia_semana, hora_inicio, hora_fin, nombre_coach, tipo_clase, negocio_id )
      `)
      .eq('horarios.negocio_id', negocioIdObjetivo)
      .eq('fecha', fecha)
      .order('horarios(hora_inicio)', { ascending: true }),
    db
      .from('horarios')
      .select('id', { count: 'exact', head: true })
      .eq('negocio_id', negocioIdObjetivo)
      .eq('activo', true),
    db
      .from('visitas')
      .select(`
        id, fecha, user_id,
        users ( id, nombre, email )
      `)
      .eq('negocio_id', negocioIdObjetivo)
      .gte('fecha', inicioDiaCheckins)
      .lt('fecha', finDiaCheckins)
      .order('fecha', { ascending: false }),
  ])

  if (reservacionesError || horariosError || checkinsError) {
    return NextResponse.json(
      { error: reservacionesError?.message ?? horariosError?.message ?? checkinsError?.message ?? 'Error al cargar dashboard' },
      { status: 500 }
    )
  }

  const checkinsHoy = ((checkinsHoyRaw ?? []) as CheckinHoyDB[]).map((checkin) => {
    const usuario = obtenerRelacion(checkin.users)
    return {
      id: checkin.id,
      fecha: checkin.fecha,
      user_id: checkin.user_id,
      usuario_nombre: usuario?.nombre ?? 'Usuario',
      usuario_email: usuario?.email ?? null,
    } satisfies CheckinHoyDashboard
  })

  const fechaAnalisisFin = new Date(`${fecha}T00:00:00`)
  const fechaAnalisisInicio = new Date(fechaAnalisisFin)
  fechaAnalisisInicio.setDate(fechaAnalisisInicio.getDate() - (PERIODO_INTELIGENCIA_DIAS - 1))
  const inicioAnalisisISO = formatoFechaISO(fechaAnalisisInicio)
  const finAnalisisISO = formatoFechaISO(fechaAnalisisFin)

  let reservacionesHistoricas: ReservacionHistoricaDashboard[] = []
  const reservacionesHistoricasResult = await db
    .from('reservaciones')
    .select(`
      fecha, estado,
      horarios!inner ( hora_inicio, dia_semana, negocio_id )
    `)
    .eq('horarios.negocio_id', negocioIdObjetivo)
    .gte('fecha', inicioAnalisisISO)
    .lte('fecha', finAnalisisISO)
    .returns<ReservacionHistoricaDashboard[]>()

  if (!reservacionesHistoricasResult.error) {
    reservacionesHistoricas = reservacionesHistoricasResult.data ?? []
  }

  let visitasGanancias: VisitaGanancias[] = []
  const visitasConPlan = await db
    .from('visitas')
    .select('fecha, plan_usuario')
    .eq('negocio_id', negocioIdObjetivo)
    .returns<VisitaGanancias[]>()

  if (!visitasConPlan.error) {
    visitasGanancias = visitasConPlan.data ?? []
  } else if (faltaColumna(visitasConPlan.error, 'plan_usuario')) {
    const visitasFallback = await db
      .from('visitas')
      .select('fecha')
      .eq('negocio_id', negocioIdObjetivo)
      .returns<Array<{ fecha: string }>>()

    if (visitasFallback.error) {
      return NextResponse.json(
        { error: visitasFallback.error.message ?? 'Error al cargar ganancias' },
        { status: 500 }
      )
    }

    visitasGanancias = (visitasFallback.data ?? []).map((visita) => ({
      fecha: visita.fecha,
      plan_usuario: null,
    }))
  } else {
    return NextResponse.json(
      { error: visitasConPlan.error.message ?? 'Error al cargar ganancias' },
      { status: 500 }
    )
  }

  const inicioSemana = inicioSemanaLocal(new Date())
  const finSemana = new Date(inicioSemana)
  finSemana.setDate(finSemana.getDate() + 7)
  const zonaNegocio = resolverZonaNegocio({ zona: negocio.zona, ciudad: negocio.ciudad })
  const tarifasPorPlan = obtenerTarifasNegocioPorPlan(categoriaParaDashboard, zonaNegocio)

  const visitasSemana = recordPlanInicial()
  const totalSemanaPorPlan = recordPlanInicial()
  const historicoPorMes = new Map<string, { visitas: number; total_ganado: number }>()
  let totalVisitasHistoricas = 0
  let totalIngresosHistoricos = 0

  for (const visita of visitasGanancias) {
    const fechaVisita = new Date(visita.fecha)
    if (Number.isNaN(fechaVisita.getTime())) continue
    const planTarifa = planTarifaParaVisita({
      categoria: categoriaParaDashboard,
      zona: negocio.zona ?? null,
      ciudad: negocio.ciudad ?? null,
      planUsuario: visita.plan_usuario,
    })
    const tarifa = planTarifa ? tarifasPorPlan[planTarifa] : 0
    totalVisitasHistoricas += 1
    totalIngresosHistoricos += tarifa

    if (planTarifa && fechaVisita >= inicioSemana && fechaVisita < finSemana) {
      visitasSemana[planTarifa] += 1
      totalSemanaPorPlan[planTarifa] += tarifa
    }

    const claveMes = `${fechaVisita.getUTCFullYear()}-${String(fechaVisita.getUTCMonth() + 1).padStart(2, '0')}`
    const acumuladoMes = historicoPorMes.get(claveMes) ?? { visitas: 0, total_ganado: 0 }
    acumuladoMes.visitas += 1
    acumuladoMes.total_ganado += tarifa
    historicoPorMes.set(claveMes, acumuladoMes)
  }

  const historicoMensual = Array.from(historicoPorMes.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([claveMes, valores]) => ({
      mes: etiquetaMes(claveMes),
      visitas: valores.visitas,
      total_ganado: valores.total_ganado,
    }))

  const totalSemana = PLANES_MEMBRESIA.reduce((suma, plan) => suma + totalSemanaPorPlan[plan], 0)
  const ingresoPromedioVisita = totalVisitasHistoricas > 0
    ? (totalIngresosHistoricos / totalVisitasHistoricas)
    : (tarifasPorPlan.basico ?? 0)

  const rendimientoPorDiaMap = new Map<DiaSemana, { reservaciones: number; completadas: number; no_show: number }>()
  const rendimientoPorHoraMap = new Map<string, { reservaciones: number; completadas: number; no_show: number }>()
  for (const dia of ORDEN_DIAS) {
    rendimientoPorDiaMap.set(dia, { reservaciones: 0, completadas: 0, no_show: 0 })
  }

  for (const reservacion of reservacionesHistoricas) {
    const horario = obtenerRelacion(reservacion.horarios)
    if (!horario) continue
    if (reservacion.estado === 'cancelada') continue

    const acumuladoDia = rendimientoPorDiaMap.get(horario.dia_semana) ?? { reservaciones: 0, completadas: 0, no_show: 0 }
    acumuladoDia.reservaciones += 1
    if (reservacion.estado === 'completada') acumuladoDia.completadas += 1
    if (reservacion.estado === 'no_show') acumuladoDia.no_show += 1
    rendimientoPorDiaMap.set(horario.dia_semana, acumuladoDia)

    const horaNormalizada = /^\d{2}/.test(horario.hora_inicio)
      ? `${horario.hora_inicio.slice(0, 2)}:00`
      : '00:00'
    const acumuladoHora = rendimientoPorHoraMap.get(horaNormalizada) ?? { reservaciones: 0, completadas: 0, no_show: 0 }
    acumuladoHora.reservaciones += 1
    if (reservacion.estado === 'completada') acumuladoHora.completadas += 1
    if (reservacion.estado === 'no_show') acumuladoHora.no_show += 1
    rendimientoPorHoraMap.set(horaNormalizada, acumuladoHora)
  }

  const rendimientoPorDia = ORDEN_DIAS.map((dia) => {
    const acumulado = rendimientoPorDiaMap.get(dia) ?? { reservaciones: 0, completadas: 0, no_show: 0 }
    const visitasEfectivas = acumulado.completadas + acumulado.no_show
    const tasaAsistencia = visitasEfectivas > 0
      ? redondear((acumulado.completadas * 100) / visitasEfectivas, 1)
      : 0
    return {
      dia_semana: dia,
      reservaciones: acumulado.reservaciones,
      completadas: acumulado.completadas,
      no_show: acumulado.no_show,
      tasa_asistencia_pct: tasaAsistencia,
      ingreso_estimado_mxn: redondear(acumulado.completadas * ingresoPromedioVisita),
    } satisfies RendimientoDiaDashboard
  })

  const mejoresHoras = Array.from(rendimientoPorHoraMap.entries())
    .map(([horaInicio, acumulado]) => {
      const visitasEfectivas = acumulado.completadas + acumulado.no_show
      const tasaAsistencia = visitasEfectivas > 0
        ? redondear((acumulado.completadas * 100) / visitasEfectivas, 1)
        : 0
      return {
        hora_inicio: horaInicio,
        reservaciones: acumulado.reservaciones,
        completadas: acumulado.completadas,
        no_show: acumulado.no_show,
        tasa_asistencia_pct: tasaAsistencia,
        ingreso_estimado_mxn: redondear(acumulado.completadas * ingresoPromedioVisita),
      } satisfies RendimientoHoraDashboard
    })
    .sort((a, b) => {
      if (b.ingreso_estimado_mxn !== a.ingreso_estimado_mxn) return b.ingreso_estimado_mxn - a.ingreso_estimado_mxn
      if (b.completadas !== a.completadas) return b.completadas - a.completadas
      return a.hora_inicio.localeCompare(b.hora_inicio)
    })
    .slice(0, 5)

  const totalCompletadasPeriodo = rendimientoPorDia.reduce((acc, item) => acc + item.completadas, 0)
  const totalNoShowPeriodo = rendimientoPorDia.reduce((acc, item) => acc + item.no_show, 0)
  const totalEfectivasPeriodo = totalCompletadasPeriodo + totalNoShowPeriodo
  const roiOperativoPct = totalEfectivasPeriodo > 0
    ? redondear((totalCompletadasPeriodo * 100) / totalEfectivasPeriodo, 1)
    : 0

  const fechaBaseMetricas = new Date(`${fecha}T00:00:00`)
  const claveMesActual = claveMesUTC(fechaBaseMetricas)
  const fechaMesAnterior = new Date(Date.UTC(fechaBaseMetricas.getUTCFullYear(), fechaBaseMetricas.getUTCMonth() - 1, 1))
  const claveMesAnterior = claveMesUTC(fechaMesAnterior)
  const ingresosMesActual = historicoPorMes.get(claveMesActual)?.total_ganado ?? 0
  const ingresosMesAnterior = historicoPorMes.get(claveMesAnterior)?.total_ganado ?? 0
  const crecimientoMensualPct = ingresosMesAnterior > 0
    ? redondear(((ingresosMesActual - ingresosMesAnterior) * 100) / ingresosMesAnterior, 1)
    : null

  const horariosActivosCount = horariosActivos ?? 0
  const ingresoPromedioHorarioActivoSemana = horariosActivosCount > 0
    ? redondear(totalSemana / horariosActivosCount)
    : 0

  const recomendaciones: string[] = []
  const diaMasRentable = [...rendimientoPorDia]
    .sort((a, b) => b.ingreso_estimado_mxn - a.ingreso_estimado_mxn)[0]
  if (diaMasRentable && diaMasRentable.ingreso_estimado_mxn > 0) {
    recomendaciones.push(`Refuerza oferta los ${diaMasRentable.dia_semana}; es tu día con mayor retorno estimado.`)
  }
  const horaMasFuerte = mejoresHoras[0]
  if (horaMasFuerte && horaMasFuerte.ingreso_estimado_mxn > 0) {
    recomendaciones.push(`Abre más cupos cerca de las ${horaMasFuerte.hora_inicio}; es tu franja con mejor rendimiento.`)
  }
  const diaCritico = [...rendimientoPorDia]
    .filter((item) => item.reservaciones >= 3)
    .sort((a, b) => {
      if (a.tasa_asistencia_pct !== b.tasa_asistencia_pct) return a.tasa_asistencia_pct - b.tasa_asistencia_pct
      return b.no_show - a.no_show
    })[0]
  if (diaCritico && diaCritico.tasa_asistencia_pct < 70) {
    recomendaciones.push(`Revisa recordatorios en ${diaCritico.dia_semana}: su asistencia está en ${diaCritico.tasa_asistencia_pct}%.`)
  }
  if (recomendaciones.length === 0) {
    recomendaciones.push('Aún no hay suficiente volumen para recomendaciones automáticas. Mantén registro de reservas por 2-4 semanas.')
  }

  const inteligencia: InteligenciaDashboard = {
    periodo_dias: PERIODO_INTELIGENCIA_DIAS,
    roi_operativo_pct: roiOperativoPct,
    ingreso_promedio_visita_mxn: redondear(ingresoPromedioVisita),
    ingreso_promedio_horario_activo_semana_mxn: ingresoPromedioHorarioActivoSemana,
    ingresos_mes_actual_mxn: redondear(ingresosMesActual),
    ingresos_mes_anterior_mxn: redondear(ingresosMesAnterior),
    crecimiento_mensual_pct: crecimientoMensualPct,
    rendimiento_por_dia: rendimientoPorDia,
    mejores_horas: mejoresHoras,
    recomendaciones,
  }

  let pagosHistorico: PagoSemanalDashboard[] = []
  const pagosResult = await db
    .from('pagos_negocios')
    .select('periodo_inicio, periodo_fin, visitas_basico, visitas_plus, visitas_total, total_mxn, estado, stripe_transfer_id, created_at')
    .eq('negocio_id', negocioIdObjetivo)
    .order('periodo_fin', { ascending: false })
    .limit(20)
    .returns<PagoNegocioDB[]>()

  if (!pagosResult.error) {
    pagosHistorico = (pagosResult.data ?? []).map((pago) => ({
      periodo_inicio: pago.periodo_inicio,
      periodo_fin: pago.periodo_fin,
      visitas_basico: pago.visitas_basico ?? 0,
      visitas_plus: pago.visitas_plus ?? 0,
      visitas_total: pago.visitas_total ?? 0,
      total_mxn: pago.total_mxn ?? 0,
      estado: estadoPagoDashboard(pago.estado),
      stripe_transfer_id: pago.stripe_transfer_id ?? null,
      created_at: pago.created_at ?? null,
    }))
  } else if (!faltaRelacion(pagosResult.error, 'pagos_negocios')) {
    return NextResponse.json(
      { error: pagosResult.error.message ?? 'Error al cargar historial de pagos' },
      { status: 500 }
    )
  }

  const inicioSemanaActual = formatoFechaISO(inicioSemana)
  const finSemanaActual = formatoFechaISO(finSemanaLocal(inicioSemana))
  const proximoPagoEstimado: PagoSemanalDashboard = {
    periodo_inicio: inicioSemanaActual,
    periodo_fin: finSemanaActual,
    visitas_basico: visitasSemana.basico,
    visitas_plus: visitasSemana.plus,
    visitas_total: visitasSemana.total,
    total_mxn: totalSemana,
    estado: 'pendiente',
    stripe_transfer_id: null,
    created_at: null,
  }

  const pagoSemanaActual = pagosHistorico.find(
    pago => pago.periodo_inicio === inicioSemanaActual && pago.periodo_fin === finSemanaActual
  )

  return NextResponse.json({
    sin_negocio: false,
    fecha,
    negocio,
    checkins_hoy: checkinsHoy,
    servicios_disponibles: serviciosDisponibles,
    resumen: {
      reservaciones_hoy: (reservaciones ?? []).length,
      checkins_hoy: checkinsHoy.length,
      horarios_activos: horariosActivos ?? 0,
    },
    ganancias: {
      tarifas_por_plan: tarifasPorPlan,
      semana: {
        visitas_por_plan: visitasSemana,
        total_por_plan: totalSemanaPorPlan,
        total_a_cobrar: totalSemana,
      },
      historico_mensual: historicoMensual,
      nota: NOTA_GANANCIAS,
    },
    pagos: {
      historial_semanal: pagosHistorico,
      proximo_pago_estimado: pagoSemanaActual ?? proximoPagoEstimado,
    },
    inteligencia,
    reservaciones: reservaciones ?? [],
  })
}

export async function PATCH(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'No autenticado' }, { status: 401 })

  const db = admin()
  const { data: perfil } = await db
    .from('users')
    .select('rol, negocio_id')
    .eq('id', user.id)
    .single<Perfil>()

  if (!perfil || !['staff', 'admin'].includes(perfil.rol)) {
    return NextResponse.json({ error: 'Sin permisos' }, { status: 403 })
  }

  const body = await request.json().catch(() => null) as {
    instagram_handle?: unknown
    tiktok_handle?: unknown
    negocio_id?: unknown
  } | null

  if (!body) {
    return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
  }

  const { searchParams } = new URL(request.url)
  const negocioIdBody = typeof body.negocio_id === 'string' ? body.negocio_id : null
  const negocioIdQuery = searchParams.get('negocio_id')
  const negocioIdObjetivo = perfil.rol === 'staff'
    ? perfil.negocio_id
    : (negocioIdBody ?? negocioIdQuery ?? perfil.negocio_id)

  if (!negocioIdObjetivo) {
    return NextResponse.json({ error: 'negocio_id requerido' }, { status: 400 })
  }

  const instagramHandle = normalizarHandle(body.instagram_handle)
  const tiktokHandle = normalizarHandle(body.tiktok_handle)

  const payload: Record<string, string | null> = {
    instagram_handle: instagramHandle,
    tiktok_handle: tiktokHandle,
  }

  let error: { message?: string } | null = null

  for (let intento = 0; intento < 3; intento += 1) {
    const resultado = await db
      .from('negocios')
      .update(payload)
      .eq('id', negocioIdObjetivo)

    if (!resultado.error) {
      error = null
      break
    }

    error = resultado.error
    if (faltaColumna(resultado.error, 'tiktok_handle') && 'tiktok_handle' in payload) {
      delete payload.tiktok_handle
      continue
    }
    if (faltaColumna(resultado.error, 'instagram_handle') && 'instagram_handle' in payload) {
      delete payload.instagram_handle
      continue
    }
    break
  }

  if (error) {
    return NextResponse.json(
      { error: error.message ?? 'No se pudo actualizar el perfil del negocio' },
      { status: 500 }
    )
  }

  return NextResponse.json({
    ok: true,
    negocio: {
      id: negocioIdObjetivo,
      instagram_handle: 'instagram_handle' in payload ? instagramHandle : null,
      tiktok_handle: 'tiktok_handle' in payload ? tiktokHandle : null,
    },
  })
}
