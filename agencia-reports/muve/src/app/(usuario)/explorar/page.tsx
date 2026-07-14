'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  CATEGORIA_LABELS,
  CIUDAD_LABELS,
  CIUDADES_OPERATIVAS,
  DIA_LABELS,
  formatHora,
  proximaFecha,
  type DiaSemana,
  type Ciudad,
  type Negocio,
  type PlanMembresia,
  type ServicioNegocio,
  type TipoClaseGenero,
} from '@/types'
import {
  CREDITOS_POR_PLAN,
  MAX_VISITAS_POR_LUGAR,
  PLAN_LABELS,
  normalizarCategoriaNegocio,
  normalizarCategoriasNegocio,
  normalizarPlan,
  puedeReservarConPlan,
} from '@/lib/planes'
import { fechaHoyEnCiudad } from '@/lib/fechas'

type EstadoPlanUsuario = {
  authenticated: boolean
  plan_activo: boolean
  plan: PlanMembresia | null
  creditos_extra: number
  creditos_disponibles: number
  limite_creditos_ciclo: number
  max_creditos_por_lugar: number
  creditos_usados_ciclo: number
  creditos_restantes_ciclo: number
}
type FiltroCategoria = 'todas' | 'gimnasio' | 'clases' | 'wellness' | 'restaurantes'
type HorarioExplorar = {
  id: string
  dia_semana: DiaSemana
  hora_inicio: string
  hora_fin: string
  tipo_servicio?: 'clase' | 'gym' | null
  tipo_clase_genero?: TipoClaseGenero | null
  fecha_proxima?: string
  nombre_coach: string | null
  tipo_clase: string | null
  spots_disponibles?: number
}
type MensajeCard = { tipo: 'ok' | 'error'; texto: string }

const FILTROS_CATEGORIA: Array<{ value: FiltroCategoria; label: string }> = [
  { value: 'todas', label: 'Todas' },
  { value: 'gimnasio', label: 'Gimnasio' },
  { value: 'clases', label: 'Clases' },
  { value: 'wellness', label: 'Wellness' },
  { value: 'restaurantes', label: 'Restaurantes' },
]
const MAX_INTENTOS_CARGA_NEGOCIOS = 3
const RETRASO_BASE_REINTENTO_MS = 700
const RESTAURANTE_CONFIG_PREFIX = '__MUVET_RESTAURANTE_CONFIG__:'

async function obtenerEstadoPlanUsuario(): Promise<EstadoPlanUsuario> {
  try {
    const res = await fetch('/api/usuario/plan', { cache: 'no-store' })
    if (!res.ok) {
      return {
        authenticated: false,
        plan_activo: false,
        plan: null,
        creditos_extra: 0,
        creditos_disponibles: 0,
        limite_creditos_ciclo: 0,
        max_creditos_por_lugar: 0,
        creditos_usados_ciclo: 0,
        creditos_restantes_ciclo: 0,
      }
    }

    const data = await res.json()
    const plan = normalizarPlan(data.plan)
    const authenticated = Boolean(data.authenticated)
    const planActivo = Boolean(data.plan_activo) || Boolean(plan)
    const creditosExtra = Number.isFinite(data.creditos_extra) ? Number(data.creditos_extra) : 0
    const creditosTotalesPlan = plan ? CREDITOS_POR_PLAN[plan] : 0
    const maxPorLugarPlan = plan ? MAX_VISITAS_POR_LUGAR[plan] : 0
    const creditosUsados = Number.isFinite(data.creditos_usados_ciclo ?? data.creditos_usados ?? data.visitas_usadas_mes)
      ? Number(data.creditos_usados_ciclo ?? data.creditos_usados ?? data.visitas_usadas_mes)
      : 0
    const creditosDisponibles = Number.isFinite(data.creditos_disponibles ?? data.visitas_disponibles)
      ? Number(data.creditos_disponibles ?? data.visitas_disponibles)
      : (creditosTotalesPlan + creditosExtra)
    const creditosRestantes = Number.isFinite(data.creditos_restantes_ciclo ?? data.visitas_restantes_mes)
      ? Number(data.creditos_restantes_ciclo ?? data.visitas_restantes_mes)
      : Math.max(creditosDisponibles - creditosUsados, 0)
    const limiteCreditosCiclo = Number.isFinite(data.limite_creditos_ciclo ?? data.limite_visitas_mensuales)
      ? Number(data.limite_creditos_ciclo ?? data.limite_visitas_mensuales)
      : creditosTotalesPlan
    return {
      authenticated,
      plan_activo: planActivo,
      plan,
      creditos_extra: creditosExtra,
      creditos_disponibles: creditosDisponibles,
      limite_creditos_ciclo: limiteCreditosCiclo,
      max_creditos_por_lugar: Number.isFinite(data.max_creditos_por_lugar ?? data.max_visitas_por_lugar)
        ? Number(data.max_creditos_por_lugar ?? data.max_visitas_por_lugar)
        : maxPorLugarPlan,
      creditos_usados_ciclo: creditosUsados,
      creditos_restantes_ciclo: creditosRestantes,
    }
  } catch {
    return {
      authenticated: false,
      plan_activo: false,
      plan: null,
      creditos_extra: 0,
      creditos_disponibles: 0,
      limite_creditos_ciclo: 0,
      max_creditos_por_lugar: 0,
      creditos_usados_ciclo: 0,
      creditos_restantes_ciclo: 0,
    }
  }
}

function planRequeridoNegocio(negocio: Negocio): PlanMembresia {
  if (negocio.nivel === 'plus' || negocio.nivel === 'total') return negocio.nivel
  return 'basico'
}

function formatearFechaISO(fecha: Date): string {
  const anio = fecha.getFullYear()
  const mes = String(fecha.getMonth() + 1).padStart(2, '0')
  const dia = String(fecha.getDate()).padStart(2, '0')
  return `${anio}-${mes}-${dia}`
}

function normalizarHandleSocial(handle: string | null | undefined): string | null {
  if (!handle) return null
  const limpio = handle.trim().replace(/^@+/, '')
  return limpio.length > 0 ? limpio : null
}
function obtenerOfertaVisible(ofertaDescripcion: string | null | undefined): string | null {
  if (typeof ofertaDescripcion !== 'string') return null
  const descripcionLimpia = ofertaDescripcion.trim()
  if (!descripcionLimpia) return null
  const caracteres = Array.from(descripcionLimpia)
  if (caracteres.length <= 60) return descripcionLimpia
  return `${caracteres.slice(0, 60).join('')}...`
}
function obtenerBeneficioRestaurante(negocio: Negocio): string | null {
  if (typeof negocio.oferta_descripcion === 'string' && negocio.oferta_descripcion.trim()) {
    return negocio.oferta_descripcion.trim()
  }
  if (typeof negocio.servicios_incluidos !== 'string') return null

  const serviciosIncluidos = negocio.servicios_incluidos.trim()
  if (!serviciosIncluidos) return null
  if (!serviciosIncluidos.startsWith(RESTAURANTE_CONFIG_PREFIX)) return serviciosIncluidos

  const payload = serviciosIncluidos.slice(RESTAURANTE_CONFIG_PREFIX.length).trim()
  if (!payload) return null

  try {
    const parsed = JSON.parse(payload) as { servicio?: unknown }
    if (typeof parsed.servicio === 'string' && parsed.servicio.trim()) {
      return parsed.servicio.trim()
    }
  } catch {
    return payload
  }

  return payload
}

function inicialesNegocio(nombre: string) {
  return nombre
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(fragmento => fragmento[0]?.toUpperCase() ?? '')
    .join('')
}

function formatMoneyMxn(monto: number) {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    maximumFractionDigits: 0,
  }).format(monto)
}

function resumenDiasAccesoGym(dias: DiaSemana[]) {
  const orden: DiaSemana[] = ['lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo']
  const unicos = orden.filter((dia) => dias.includes(dia))
  if (unicos.length === 7) return 'Todos los días'
  if (
    ['lunes', 'martes', 'miercoles', 'jueves', 'viernes'].every((dia) => unicos.includes(dia as DiaSemana))
    && !unicos.includes('sabado')
    && !unicos.includes('domingo')
  ) {
    return 'Lunes a Viernes'
  }
  if (unicos.length === 2 && unicos.includes('sabado') && unicos.includes('domingo')) {
    return 'Sábado y Domingo'
  }
  return unicos.map((dia) => DIA_LABELS[dia]).join(', ')
}

function resumirAccesosGym(horarios: HorarioExplorar[]) {
  const grupos = new Map<string, DiaSemana[]>()
  for (const horario of horarios) {
    if (horario.tipo_servicio !== 'gym') continue
    const key = `${horario.hora_inicio}-${horario.hora_fin}`
    const dias = grupos.get(key) ?? []
    dias.push(horario.dia_semana)
    grupos.set(key, dias)
  }

  return Array.from(grupos.entries()).map(([rango, dias]) => {
    const [inicio, fin] = rango.split('-')
    return `Acceso MUVET: ${resumenDiasAccesoGym(dias)} ${formatHora(inicio)} — ${formatHora(fin)}`
  })
}


function serviciosWellnessVisibles(negocio: Negocio): ServicioNegocio[] {
  return Array.isArray(negocio.servicios_disponibles)
    ? negocio.servicios_disponibles.filter((servicio) => servicio?.activo !== false)
    : []
}

function serviciosWellnessReservables(negocio: Negocio): ServicioNegocio[] {
  return serviciosWellnessVisibles(negocio)
    .filter((servicio) => typeof servicio.id === 'string' && !servicio.id.startsWith('texto-'))
}

export default function ExplorarPage() {
  const router = useRouter()
  const [negocios, setNegocios] = useState<Negocio[]>([])
  const [cargando, setCargando] = useState(true)
  const [autenticado, setAutenticado] = useState(false)
  const [planActivo, setPlanActivo] = useState(false)
  const [planUsuario, setPlanUsuario] = useState<PlanMembresia | null>(null)
  const [visitasDisponiblesMes, setVisitasDisponiblesMes] = useState(0)
  const [maxVisitasPorLugar, setMaxVisitasPorLugar] = useState(0)
  const [visitasRestantesMes, setVisitasRestantesMes] = useState(0)
  const [visitasRestantesPorNegocio, setVisitasRestantesPorNegocio] = useState<Record<string, number>>({})
  const [filtroCiudad, setFiltroCiudad] = useState<Ciudad | 'todas'>('todas')
  const [filtroCategoria, setFiltroCategoria] = useState<FiltroCategoria>('todas')
  const [menuReservasAbiertoPorNegocioId, setMenuReservasAbiertoPorNegocioId] =
    useState<Record<string, boolean>>({})
  const [horariosPorNegocioId, setHorariosPorNegocioId] =
    useState<Record<string, HorarioExplorar[]>>({})
  const [cargandoHorariosPorNegocioId, setCargandoHorariosPorNegocioId] =
    useState<Record<string, boolean>>({})
  const [errorHorariosPorNegocioId, setErrorHorariosPorNegocioId] =
    useState<Record<string, string | null>>({})
  const [mensajeReservaPorNegocioId, setMensajeReservaPorNegocioId] =
    useState<Record<string, MensajeCard | null>>({})
  const [servicioSeleccionadoPorNegocioId, setServicioSeleccionadoPorNegocioId] =
    useState<Record<string, string>>({})
  const [reservandoHorarioId, setReservandoHorarioId] = useState<string | null>(null)
  const [reservandoDiaRestaurante, setReservandoDiaRestaurante] = useState<string | null>(null)
  const [errorCargaNegocios, setErrorCargaNegocios] = useState<string | null>(null)
  const [reintentandoNegocios, setReintentandoNegocios] = useState(false)
  const [intentoActualCargaNegocios, setIntentoActualCargaNegocios] = useState(1)
  const [tokenRecargaNegocios, setTokenRecargaNegocios] = useState(0)

  useEffect(() => {
    let activo = true

    async function cargarNegociosYPlan() {
      setCargando(true)
      setErrorCargaNegocios(null)
      setReintentandoNegocios(false)
      setIntentoActualCargaNegocios(1)

      const estadoPlan = await obtenerEstadoPlanUsuario()
      let negociosCargados: Negocio[] = []
      let visitasRestantesNegocio: Record<string, number> = {}
      let ultimoErrorNegocios: string | null = null

      for (let intento = 1; intento <= MAX_INTENTOS_CARGA_NEGOCIOS; intento += 1) {
        setIntentoActualCargaNegocios(intento)
        setReintentandoNegocios(intento > 1)

        const respuestaNegocios = await fetch('/api/explorar/negocios', { cache: 'no-store' })
        const payloadNegocios = await respuestaNegocios
          .json()
          .catch(() => ({ negocios: [], error: 'Respuesta inválida' }))

        console.log('[explorar] resultado query negocios activos', {
          intento,
          data: payloadNegocios.negocios ?? [],
          error: payloadNegocios.error ?? null,
          ok: respuestaNegocios.ok,
          status: respuestaNegocios.status,
        })

        if (respuestaNegocios.ok) {
          negociosCargados = (payloadNegocios.negocios ?? []) as Negocio[]
          visitasRestantesNegocio = typeof payloadNegocios.visitas_restantes_por_negocio === 'object' && payloadNegocios.visitas_restantes_por_negocio !== null
            ? payloadNegocios.visitas_restantes_por_negocio as Record<string, number>
            : {}
          ultimoErrorNegocios = null
          break
        }

        ultimoErrorNegocios = payloadNegocios.error
          ?? `Error ${respuestaNegocios.status} al cargar negocios`

        if (intento < MAX_INTENTOS_CARGA_NEGOCIOS) {
          const retraso = RETRASO_BASE_REINTENTO_MS * intento
          await new Promise((resolve) => setTimeout(resolve, retraso))
        }
      }

      if (!activo) return

      setAutenticado(estadoPlan.authenticated)
      setPlanActivo(estadoPlan.plan_activo)
      setPlanUsuario(estadoPlan.plan)
      setVisitasDisponiblesMes(estadoPlan.creditos_disponibles)
      setMaxVisitasPorLugar(estadoPlan.max_creditos_por_lugar)
      setVisitasRestantesMes(estadoPlan.creditos_restantes_ciclo)
      setVisitasRestantesPorNegocio(visitasRestantesNegocio)
      setNegocios(negociosCargados)
      setErrorCargaNegocios(ultimoErrorNegocios)
      setReintentandoNegocios(false)

      setCargando(false)
    }

    void cargarNegociosYPlan()

    return () => {
      activo = false
    }
  }, [tokenRecargaNegocios])

  const cargarHorarios = useCallback(async (negocioId: string) => {
    setCargandoHorariosPorNegocioId((prev) => ({ ...prev, [negocioId]: true }))
    setErrorHorariosPorNegocioId((prev) => ({ ...prev, [negocioId]: null }))

    try {
      const res = await fetch(`/api/negocio/horarios?negocio_id=${encodeURIComponent(negocioId)}&solo_futuros=true`, {
        cache: 'no-store',
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        setHorariosPorNegocioId((prev) => ({ ...prev, [negocioId]: [] }))
        setErrorHorariosPorNegocioId((prev) => ({
          ...prev,
          [negocioId]: data.error ?? 'No se pudieron cargar horarios',
        }))
        return
      }

      const horariosOrdenados = ((data.horarios ?? []) as HorarioExplorar[])
        .slice()
        .sort((a, b) => {
          const keyA = `${a.fecha_proxima ?? '9999-12-31'}T${a.hora_inicio}`
          const keyB = `${b.fecha_proxima ?? '9999-12-31'}T${b.hora_inicio}`
          return keyA.localeCompare(keyB)
        })

      setHorariosPorNegocioId((prev) => ({ ...prev, [negocioId]: horariosOrdenados }))
    } catch {
      setHorariosPorNegocioId((prev) => ({ ...prev, [negocioId]: [] }))
      setErrorHorariosPorNegocioId((prev) => ({
        ...prev,
        [negocioId]: 'Error de conexión al cargar horarios',
      }))
    } finally {
      setCargandoHorariosPorNegocioId((prev) => ({ ...prev, [negocioId]: false }))
    }
  }, [])

  const abrirOCerrarMenuReservas = useCallback((negocio: Negocio, estaAbierto: boolean) => {
    const negocioId = negocio.id
    const categoriaNegocio = normalizarCategoriaNegocio(negocio.categoria)
    if (estaAbierto) {
      setMenuReservasAbiertoPorNegocioId((prev) => ({ ...prev, [negocioId]: false }))
      return
    }
    if (categoriaNegocio === 'estetica') {
      const reservables = serviciosWellnessReservables(negocio)
      setServicioSeleccionadoPorNegocioId((prev) => {
        const actual = prev[negocioId] ?? ''
        if (actual && reservables.some((servicio) => servicio.id === actual)) return prev
        return { ...prev, [negocioId]: reservables[0]?.id ?? '' }
      })
    }

    setMenuReservasAbiertoPorNegocioId((prev) => ({ ...prev, [negocioId]: true }))
    setMensajeReservaPorNegocioId((prev) => ({ ...prev, [negocioId]: null }))
    void cargarHorarios(negocioId)
  }, [cargarHorarios])
  // Los restaurantes no tienen clases ni horarios: se reserva el día completo.
  const reservarDiaRestaurante = useCallback(async (negocio: Negocio, offsetDias: 0 | 1) => {
    const negocioId = negocio.id
    const etiquetaDia = offsetDias === 0 ? 'hoy' : 'mañana'
    setReservandoDiaRestaurante(`${negocioId}:${offsetDias}`)
    setMensajeReservaPorNegocioId((prev) => ({ ...prev, [negocioId]: null }))

    try {
      const res = await fetch('/api/reservaciones', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          negocio_id: negocioId,
          fecha: fechaHoyEnCiudad(negocio.ciudad, offsetDias),
        }),
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        setMensajeReservaPorNegocioId((prev) => ({
          ...prev,
          [negocioId]: { tipo: 'error', texto: data.error ?? 'No se pudo crear la reservación' },
        }))
        return
      }

      setMensajeReservaPorNegocioId((prev) => ({
        ...prev,
        [negocioId]: {
          tipo: 'ok',
          texto: `Reservación confirmada para ${etiquetaDia}. Muestra tu QR al llegar.`,
        },
      }))
    } catch {
      setMensajeReservaPorNegocioId((prev) => ({
        ...prev,
        [negocioId]: { tipo: 'error', texto: 'Error de conexión al crear la reservación' },
      }))
    } finally {
      setReservandoDiaRestaurante(null)
    }
  }, [])

  const reservarHorario = useCallback(async (negocio: Negocio, horario: HorarioExplorar) => {
    const negocioId = negocio.id
    const categoriaNegocio = normalizarCategoriaNegocio(negocio.categoria)
    const fecha = typeof horario.fecha_proxima === 'string' && horario.fecha_proxima.length > 0
      ? horario.fecha_proxima
      : formatearFechaISO(proximaFecha(horario.dia_semana))
    const payload: { horario_id: string; fecha: string; servicio_id?: string } = {
      horario_id: horario.id,
      fecha,
    }
    if (categoriaNegocio === 'estetica') {
      const servicioIdSeleccionado = servicioSeleccionadoPorNegocioId[negocioId] ?? ''
      if (!servicioIdSeleccionado) {
        setMensajeReservaPorNegocioId((prev) => ({
          ...prev,
          [negocioId]: { tipo: 'error', texto: 'Selecciona un servicio wellness antes de reservar' },
        }))
        return
      }
      payload.servicio_id = servicioIdSeleccionado
    }
    setReservandoHorarioId(horario.id)
    setMensajeReservaPorNegocioId((prev) => ({ ...prev, [negocioId]: null }))

    try {
      const res = await fetch('/api/reservaciones', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))

      if (!res.ok) {
        setMensajeReservaPorNegocioId((prev) => ({
          ...prev,
          [negocioId]: { tipo: 'error', texto: data.error ?? 'No se pudo crear la reservación' },
        }))
        return
      }

      setMensajeReservaPorNegocioId((prev) => ({
        ...prev,
        [negocioId]: {
          tipo: 'ok',
          texto: `Reservación confirmada para ${DIA_LABELS[horario.dia_semana]} ${formatHora(horario.hora_inicio)}`,
        },
      }))
      void cargarHorarios(negocioId)
    } catch {
      setMensajeReservaPorNegocioId((prev) => ({
        ...prev,
        [negocioId]: { tipo: 'error', texto: 'Error de conexión al crear la reservación' },
      }))
    } finally {
      setReservandoHorarioId(null)
    }
  }, [cargarHorarios, servicioSeleccionadoPorNegocioId])

  const planEfectivo = planActivo ? (planUsuario ?? 'basico') : null
  const requiereMembresia = !autenticado || !planEfectivo
  const ciudadesDisponibles = useMemo(() => {
    return [...CIUDADES_OPERATIVAS].sort((a, b) =>
      CIUDAD_LABELS[a].localeCompare(CIUDAD_LABELS[b], 'es')
    )
  }, [])

  const negociosFiltrados = useMemo(() => {
    let resultado = negocios

    if (filtroCiudad !== 'todas') {
      resultado = resultado.filter((negocio) => negocio.ciudad === filtroCiudad)
    }

    if (filtroCategoria === 'wellness') {
      resultado = resultado.filter((negocio) => normalizarCategoriaNegocio(negocio.categoria) === 'estetica')
    } else if (filtroCategoria === 'restaurantes') {
      resultado = resultado.filter((negocio) => normalizarCategoriaNegocio(negocio.categoria) === 'restaurante')
    } else if (filtroCategoria !== 'todas') {
      resultado = resultado.filter((negocio) => normalizarCategoriaNegocio(negocio.categoria) === filtroCategoria)
    }

    return resultado
  }, [negocios, filtroCiudad, filtroCategoria])

  useEffect(() => {
    const negociosObjetivo = negociosFiltrados
      .filter((negocio) => normalizarCategoriaNegocio(negocio.categoria) !== 'restaurante')
      .map((negocio) => negocio.id)
      .filter((negocioId) => (
        !Object.prototype.hasOwnProperty.call(horariosPorNegocioId, negocioId)
        && !cargandoHorariosPorNegocioId[negocioId]
      ))

    for (const negocioId of negociosObjetivo) {
      void cargarHorarios(negocioId)
    }
  }, [negociosFiltrados, horariosPorNegocioId, cargandoHorariosPorNegocioId, cargarHorarios])
  const regresarOInicio = useCallback(() => {
    router.push('/dashboard')
  }, [router])

  return (
    <div className={`min-h-screen bg-[#F7F7F7] ${requiereMembresia ? 'pb-36' : 'pb-20'}`}>
      <div className="bg-white px-4 py-6 shadow-sm">
        <button
          type="button"
          onClick={regresarOInicio}
          className="mb-3 inline-flex items-center rounded-lg border border-[#E5E5E5] bg-white px-3 py-2 text-xs font-bold uppercase tracking-wider text-[#555] hover:border-[#0A0A0A] hover:text-[#0A0A0A]"
        >
          ← Inicio
        </button>
        <h1 className="text-2xl font-black tracking-tight text-[#0A0A0A]">Explorar</h1>
        <p className="mt-1 text-sm text-[#888]">
          {negociosFiltrados.length} {negociosFiltrados.length === 1 ? 'lugar' : 'lugares'} disponibles
        </p>
        <p className="mt-1 text-xs font-semibold uppercase tracking-wider text-[#6B4FE8]">
          {planEfectivo ? `Plan ${PLAN_LABELS[planEfectivo]}` : 'Sin membresía activa'}
        </p>
        {!autenticado && (
          <div className="mt-3 rounded-2xl bg-[#E8FF47] p-4 text-[#0A0A0A]">
            <h2 className="text-lg font-black">Activa tu membresía MUVET</h2>
            <p className="mt-1 text-sm">
              Accede a gimnasios, estudios, spas y más con un solo plan mensual.
            </p>
            <button
              type="button"
              onClick={() => router.push('/planes')}
              className="mt-3 rounded-full bg-[#0A0A0A] px-4 py-2 text-xs font-black uppercase tracking-wider text-[#E8FF47] transition-colors hover:bg-[#222]"
            >
              Ver planes
            </button>
          </div>
        )}
        {autenticado && !planEfectivo && (
          <div className="mt-3 rounded-2xl bg-[#E8FF47] p-4 text-[#0A0A0A]">
            <h2 className="text-lg font-black">Tu plan está inactivo</h2>
            <p className="mt-1 text-sm">
              Reactívalo para reservar en los lugares de MUVET.
            </p>
            <button
              type="button"
              onClick={() => router.push('/planes')}
              className="mt-3 rounded-full bg-[#0A0A0A] px-4 py-2 text-xs font-black uppercase tracking-wider text-[#E8FF47] transition-colors hover:bg-[#222]"
            >
              Reactivar plan
            </button>
          </div>
        )}
        {planEfectivo && (
          <div className="mt-3 rounded-xl border border-[#E5E5E5] bg-[#FAFAFA] p-3">
            <p className="text-sm font-bold text-[#0A0A0A]">
              Créditos disponibles este ciclo: {visitasRestantesMes} de {visitasDisponiblesMes}
            </p>
            <p className="mt-1 text-xs text-[#666]">
              Máximo {maxVisitasPorLugar} créditos por lugar con tu plan.
            </p>
          </div>
        )}

        <div className="mt-4 rounded-xl border border-[#E5E5E5] bg-[#FAFAFA] p-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-[#777]">
            Filtrar por
          </p>

          <div className="mt-2">
            <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-[#555]">
              Ciudad
            </label>
            <select
              value={filtroCiudad}
              onChange={(event) => setFiltroCiudad(event.target.value as Ciudad | 'todas')}
              className="w-full rounded-lg border border-[#E5E5E5] bg-white px-3 py-2 text-sm text-[#0A0A0A] outline-none focus:border-[#6B4FE8]"
            >
              <option value="todas">Todas las ciudades</option>
              {ciudadesDisponibles.map((ciudad) => (
                <option key={ciudad} value={ciudad}>
                  {CIUDAD_LABELS[ciudad]}
                </option>
              ))}
            </select>
          </div>

          <div className="mt-3">
            <p className="mb-1 text-xs font-bold uppercase tracking-wider text-[#555]">
              Categoría
            </p>
            <div className="flex flex-wrap gap-2">
              {FILTROS_CATEGORIA.map((categoria) => {
                const activa = filtroCategoria === categoria.value

                return (
                  <button
                    key={categoria.value}
                    type="button"
                    onClick={() => setFiltroCategoria(categoria.value)}
                    className={`rounded-full px-3 py-1.5 text-xs font-bold transition-colors ${
                      activa
                        ? 'bg-[#6B4FE8] text-white'
                        : 'border border-[#E5E5E5] bg-white text-[#555] hover:border-[#6B4FE8] hover:text-[#6B4FE8]'
                    }`}
                  >
                    {categoria.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="p-4">
        {cargando ? (
          <p className="mt-8 text-center text-sm text-[#888]">
            {reintentandoNegocios
              ? `Reintentando conexión... intento ${intentoActualCargaNegocios} de ${MAX_INTENTOS_CARGA_NEGOCIOS}`
              : 'Cargando negocios...'}
          </p>
        ) : negociosFiltrados.length === 0 ? (
          <div className="mt-16 text-center">
            {errorCargaNegocios ? (
              <div className="mx-auto max-w-xl rounded-xl border border-red-200 bg-red-50 px-4 py-4 text-left">
                <p className="text-sm font-black text-red-800">
                  Error al cargar negocios
                </p>
                <p className="mt-1 text-xs text-red-700">
                  {errorCargaNegocios}
                </p>
                <button
                  type="button"
                  onClick={() => setTokenRecargaNegocios((prev) => prev + 1)}
                  className="mt-3 rounded-lg bg-red-700 px-3 py-2 text-xs font-bold text-white hover:bg-red-800"
                >
                  Reintentar ahora
                </button>
              </div>
            ) : (
              <p className="font-bold text-[#0A0A0A]">No hay negocios disponibles aún</p>
            )}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {negociosFiltrados.map((negocio) => {
              const categoriaNegocio = normalizarCategoriaNegocio(negocio.categoria)
              const categoriasNegocio = normalizarCategoriasNegocio(negocio.categorias, negocio.categoria)
              const planRequerido = planRequeridoNegocio(negocio)
              const bloqueadoPorMembresia = !planEfectivo
              const puedeReservar = !bloqueadoPorMembresia && planEfectivo
                ? puedeReservarConPlan(planEfectivo, planRequerido)
                : false
              const instagramHandle = normalizarHandleSocial(negocio.instagram_handle)
              const tiktokHandle = normalizarHandleSocial(negocio.tiktok_handle)
              const esWellness = categoriaNegocio === 'estetica'
              const esRestaurante = categoriaNegocio === 'restaurante'
              const ofertaRestauranteVisible = esRestaurante
                ? obtenerOfertaVisible(obtenerBeneficioRestaurante(negocio))
                : null
              const iniciales = inicialesNegocio(negocio.nombre)
              const menuReservasAbierto = Boolean(menuReservasAbiertoPorNegocioId[negocio.id])
              const cargandoHorarios = Boolean(cargandoHorariosPorNegocioId[negocio.id])
              const horarios = horariosPorNegocioId[negocio.id] ?? []
              const accesosGym = resumirAccesosGym(horarios)
              const disponibilidadCargada = Object.prototype.hasOwnProperty.call(horariosPorNegocioId, negocio.id)
              const errorHorarios = errorHorariosPorNegocioId[negocio.id]
              const sinHorariosFuturos = !esRestaurante && disponibilidadCargada && !cargandoHorarios && !errorHorarios && horarios.length === 0
              const mensajeReserva = mensajeReservaPorNegocioId[negocio.id]
              const serviciosWellness = esWellness
                ? serviciosWellnessVisibles(negocio)
                : []
              const serviciosWellnessDisponiblesReservables = esWellness
                ? serviciosWellnessReservables(negocio)
                : []
              const servicioSeleccionadoId = servicioSeleccionadoPorNegocioId[negocio.id] ?? ''
              const badgeNivel = bloqueadoPorMembresia
                ? {
                  texto: '🔒 Requiere membresía',
                  clase: 'bg-[#E5E5E5] text-[#666]',
                }
                : planRequerido === 'plus'
                  ? {
                    texto: puedeReservar ? 'Beneficio Plus' : '🔒 Requiere Plus',
                    clase: puedeReservar ? 'bg-[#E8FF47] text-[#0A0A0A]' : 'bg-[#E5E5E5] text-[#666]',
                  }
                  : planRequerido === 'total'
                    ? {
                      texto: puedeReservar ? 'Beneficio Total' : '🔒 Requiere Total',
                      clase: puedeReservar ? 'bg-[#6B4FE8] text-white' : 'bg-[#E5E5E5] text-[#666]',
                    }
                    : null
              const visitasRestantesAqui = planEfectivo
                ? Math.max(Number(visitasRestantesPorNegocio[negocio.id] ?? maxVisitasPorLugar), 0)
                : null
              const limiteLugarAlcanzado = typeof visitasRestantesAqui === 'number' && visitasRestantesAqui <= 0

              return (
                <div
                  key={negocio.id}
                  className={`rounded-xl border border-[#E5E5E5] bg-white p-4 ${bloqueadoPorMembresia ? 'opacity-70' : ''}`}
                  onClick={bloqueadoPorMembresia ? () => router.push('/planes') : undefined}
                  onKeyDown={bloqueadoPorMembresia ? (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      router.push('/planes')
                    }
                  } : undefined}
                  role={bloqueadoPorMembresia ? 'button' : undefined}
                  tabIndex={bloqueadoPorMembresia ? 0 : undefined}
                >
                  <div className="relative mb-3 overflow-hidden rounded-lg border border-[#E5E5E5]">
                    {negocio.imagen_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={negocio.imagen_url}
                        alt={negocio.nombre}
                        className="h-36 w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-36 w-full items-center justify-center bg-[#6B4FE8] text-4xl font-black tracking-tight text-[#E8FF47]">
                        {iniciales}
                      </div>
                    )}
                    {badgeNivel && (
                      <span className={`absolute right-2 top-2 shrink-0 rounded-full px-2 py-1 text-[10px] font-black uppercase tracking-wider ${badgeNivel.clase}`}>
                        {badgeNivel.texto}
                      </span>
                    )}
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-base font-black text-[#0A0A0A]">{negocio.nombre}</h2>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        router.push(`/negocio/${negocio.id}`)
                      }}
                      className="rounded-full border border-[#E5E5E5] px-2 py-1 text-[10px] font-black uppercase tracking-wider text-[#555] hover:border-[#0A0A0A] hover:text-[#0A0A0A]"
                    >
                      Ver detalle
                    </button>
                  </div>
                  {typeof visitasRestantesAqui === 'number' && (
                    <div className="mt-2 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] px-3 py-2">
                      <p className="text-xs font-semibold text-[#444]">
                        Te quedan {visitasRestantesAqui} visitas disponibles aquí este mes
                      </p>
                      {limiteLugarAlcanzado && (
                        <span className="mt-1 inline-flex rounded-full bg-[#E5E5E5] px-2 py-1 text-[10px] font-black uppercase tracking-wider text-[#666]">
                          Límite alcanzado
                        </span>
                      )}
                    </div>
                  )}
                  {esRestaurante ? (
                    <div className="mt-2 space-y-1 text-sm text-[#555]">
                      {negocio.descripcion && (
                        <p className="text-sm text-[#555]">{negocio.descripcion}</p>
                      )}
                      <p>
                        <span className="font-semibold text-[#0A0A0A]">Ciudad:</span> {CIUDAD_LABELS[negocio.ciudad]}
                      </p>
                      <p>
                        <span className="font-semibold text-[#0A0A0A]">Dirección:</span> {negocio.direccion}
                      </p>
                      <p>
                        <span className="font-semibold text-[#0A0A0A]">Instagram:</span>{' '}
                        {instagramHandle ? (
                          <a
                            href={`https://instagram.com/${instagramHandle}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-[#6B4FE8] underline-offset-2 hover:underline"
                          >
                            @{instagramHandle}
                          </a>
                        ) : (
                          'No disponible'
                        )}
                      </p>
                    </div>
                  ) : (
                    <div className="mt-2 space-y-1 text-sm text-[#555]">
                      <div>
                        <p className="font-semibold text-[#0A0A0A]">Categorías:</p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {categoriasNegocio.map((categoria) => (
                            <span key={`${negocio.id}-${categoria}`} className="rounded-full bg-[#EFEAFE] px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-[#6B4FE8]">
                              {categoria === 'gimnasio' ? 'GYM' : categoria === 'clases' ? 'CLASES' : CATEGORIA_LABELS[categoria]}
                            </span>
                          ))}
                        </div>
                      </div>
                      {accesosGym.length > 0 && (
                        <div>
                          {accesosGym.slice(0, 2).map((acceso) => (
                            <p key={`${negocio.id}-${acceso}`} className="text-xs font-semibold text-[#444]">
                              {acceso}
                            </p>
                          ))}
                        </div>
                      )}
                      <p>
                        <span className="font-semibold text-[#0A0A0A]">Ciudad:</span> {CIUDAD_LABELS[negocio.ciudad]}
                      </p>
                      <p>
                        <span className="font-semibold text-[#0A0A0A]">Dirección:</span> {negocio.direccion}
                      </p>
                      <p>
                        <span className="font-semibold text-[#0A0A0A]">Instagram:</span>{' '}
                        {instagramHandle ? (
                          <a
                            href={`https://instagram.com/${instagramHandle}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-[#6B4FE8] underline-offset-2 hover:underline"
                          >
                            @{instagramHandle}
                          </a>
                        ) : (
                          'No disponible'
                        )}
                      </p>
                      <p>
                        <span className="font-semibold text-[#0A0A0A]">TikTok:</span>{' '}
                        {tiktokHandle ? (
                          <a
                            href={`https://tiktok.com/@${tiktokHandle}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-semibold text-[#6B4FE8] underline-offset-2 hover:underline"
                          >
                            @{tiktokHandle}
                          </a>
                        ) : (
                          'No disponible'
                        )}
                      </p>
                    </div>
                  )}
                  {esRestaurante && ofertaRestauranteVisible && (
                    <div className="mt-3 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] p-3">
                      <p className="text-[11px] font-black uppercase tracking-widest text-[#555]">
                        Oferta MUVET
                      </p>
                      <p className="mt-1 text-sm text-[#444]">{ofertaRestauranteVisible}</p>
                    </div>
                  )}

                  {esWellness && (
                    <div className="mt-3 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[11px] font-black uppercase tracking-widest text-[#555]">
                          Servicios incluidos
                        </p>
                        <span className={`rounded-full px-2 py-1 text-[10px] font-black uppercase tracking-wider ${puedeReservar ? 'bg-[#6B4FE8]/10 text-[#6B4FE8]' : 'bg-[#E5E5E5] text-[#666]'}`}>
                          {bloqueadoPorMembresia
                            ? '🔒 Requiere membresía'
                            : puedeReservar
                            ? (planRequerido === 'total' ? 'Beneficio Total' : planRequerido === 'plus' ? 'Beneficio Plus' : 'Disponible en Básico')
                            : (planRequerido === 'total' ? 'Requiere Total' : planRequerido === 'plus' ? 'Requiere Plus' : 'Disponible en Básico')}
                        </span>
                      </div>
                      {serviciosWellness.length === 0 ? (
                        <p className="mt-1 text-xs text-[#777]">Este negocio aún no publica servicios disponibles.</p>
                      ) : (
                        <ul className="mt-2 space-y-1">
                          {serviciosWellness.map((servicio) => (
                            <li key={servicio.id} className="flex items-start justify-between gap-2 text-xs text-[#444]">
                              <span>{servicio.nombre}</span>
                              <span className="shrink-0 text-[#666]">
                                {typeof servicio.precio_normal_mxn === 'number' && servicio.precio_normal_mxn > 0
                                  ? <span className="line-through">{formatMoneyMxn(servicio.precio_normal_mxn)}</span>
                                  : 'Incluido'}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {esRestaurante ? (
                    puedeReservar ? (
                      <div className="mt-4 space-y-2">
                        <div className="grid grid-cols-2 gap-2">
                          {([0, 1] as const).map((offsetDias) => {
                            const reservandoEsteDia = reservandoDiaRestaurante === `${negocio.id}:${offsetDias}`
                            const hayOtroEnCurso = reservandoDiaRestaurante !== null && !reservandoEsteDia
                            return (
                              <button
                                key={`${negocio.id}-dia-${offsetDias}`}
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void reservarDiaRestaurante(negocio, offsetDias)
                                }}
                                disabled={limiteLugarAlcanzado || reservandoEsteDia || hayOtroEnCurso}
                                className={`rounded-lg px-3 py-2 text-sm font-bold transition-colors ${
                                  limiteLugarAlcanzado
                                    ? 'cursor-not-allowed border border-[#E5E5E5] bg-[#F7F7F7] text-[#888]'
                                    : 'bg-[#0A0A0A] text-[#E8FF47] hover:bg-[#222] disabled:opacity-60'
                                }`}
                              >
                                {reservandoEsteDia
                                  ? 'Reservando...'
                                  : offsetDias === 0
                                    ? 'Reservar para hoy'
                                    : 'Reservar para mañana'}
                              </button>
                            )
                          })}
                        </div>
                        {limiteLugarAlcanzado && (
                          <p className="text-center text-xs font-semibold text-[#888]">
                            Límite de visitas alcanzado aquí este mes
                          </p>
                        )}
                        {mensajeReserva && (
                          <div className={`rounded-md px-3 py-2 text-xs font-semibold ${
                            mensajeReserva.tipo === 'ok'
                              ? 'bg-[#E8FF47]/40 text-[#0A0A0A]'
                              : 'bg-red-100 text-red-800'
                          }`}>
                            {mensajeReserva.texto}
                          </div>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation()
                          router.push('/planes')
                        }}
                        className="mt-4 w-full rounded-lg border border-[#E5E5E5] bg-[#F7F7F7] px-3 py-2 text-sm font-bold text-[#888]"
                      >
                        {bloqueadoPorMembresia ? '🔒 Activar plan' : planRequerido === 'plus' ? 'Requiere Plus' : 'Requiere Total'}
                      </button>
                    )
                  ) : (
                    sinHorariosFuturos && puedeReservar ? (
                      <div className="mt-4 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] px-3 py-2 text-sm font-semibold text-[#666]">
                        Sin horarios disponibles por ahora
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (bloqueadoPorMembresia) {
                            router.push('/planes')
                            return
                          }
                          abrirOCerrarMenuReservas(negocio, menuReservasAbierto)
                        }}
                        disabled={(!puedeReservar && !bloqueadoPorMembresia) || limiteLugarAlcanzado}
                        className={`mt-4 w-full rounded-lg px-3 py-2 text-sm font-bold transition-colors ${
                          puedeReservar
                            ? limiteLugarAlcanzado
                              ? 'cursor-not-allowed border border-[#E5E5E5] bg-[#F7F7F7] text-[#888]'
                              : 'bg-[#0A0A0A] text-[#E8FF47] hover:bg-[#222]'
                            : bloqueadoPorMembresia
                              ? 'border border-[#E5E5E5] bg-[#F7F7F7] text-[#888]'
                              : 'cursor-not-allowed border border-[#E5E5E5] bg-[#F7F7F7] text-[#888]'
                        }`}
                      >
                        {!puedeReservar
                          ? bloqueadoPorMembresia
                            ? '🔒 Activar plan'
                            : planRequerido === 'plus'
                            ? 'Requiere Plus'
                            : 'Requiere Total'
                          : limiteLugarAlcanzado
                            ? 'Límite alcanzado'
                          : menuReservasAbierto
                            ? esWellness
                              ? 'Ocultar disponibilidad'
                              : 'Ocultar horarios'
                            : esWellness
                              ? 'Reservar servicio'
                              : 'Reservar clase'}
                      </button>
                    )
                  )}
                  {!puedeReservar && (
                    <div className="mt-2 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] px-3 py-2 text-center">
                      <p className="text-[11px] font-bold uppercase tracking-widest text-[#666]">
                        {bloqueadoPorMembresia
                          ? 'Activa tu membresía'
                          : planRequerido === 'plus'
                            ? 'Desbloquea Beneficio Plus'
                            : 'Desbloquea Beneficio Total'}
                      </p>
                      <a
                        href="/planes"
                        onClick={(event) => event.stopPropagation()}
                        className="mt-1 inline-flex rounded-full bg-[#6B4FE8] px-3 py-1 text-[10px] font-black uppercase tracking-wider text-white transition-colors hover:bg-[#5b40cd]"
                      >
                        Mejorar plan
                      </a>
                    </div>
                  )}

                  {!esRestaurante && puedeReservar && menuReservasAbierto && (
                    <div className="mt-3 rounded-lg border border-[#E5E5E5] bg-[#FAFAFA] p-3">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-[#555]">
                        {esWellness
                          ? 'Disponibilidad de agenda'
                          : 'Horarios disponibles'}
                      </p>
                      {esWellness && (
                        <div className="mt-2 rounded-md border border-[#E5E5E5] bg-white p-2">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-[#666]">
                            Servicio a reservar
                          </p>
                          {serviciosWellnessDisponiblesReservables.length === 0 ? (
                            <p className="mt-1 text-xs text-red-700">
                              Este negocio aún no configuró servicios wellness reservables.
                            </p>
                          ) : (
                            <select
                              value={servicioSeleccionadoId}
                              onChange={(event) => {
                                const value = event.target.value
                                setServicioSeleccionadoPorNegocioId((prev) => ({ ...prev, [negocio.id]: value }))
                                setMensajeReservaPorNegocioId((prev) => ({ ...prev, [negocio.id]: null }))
                              }}
                              className="mt-2 w-full rounded-md border border-[#E5E5E5] bg-white px-2 py-2 text-xs text-[#0A0A0A] outline-none focus:border-[#6B4FE8]"
                            >
                              <option value="">Selecciona un servicio...</option>
                              {serviciosWellnessDisponiblesReservables.map((servicio) => (
                                <option key={servicio.id} value={servicio.id}>
                                  {servicio.nombre}
                                  {typeof servicio.precio_normal_mxn === 'number' && servicio.precio_normal_mxn > 0
                                    ? ` — ${formatMoneyMxn(servicio.precio_normal_mxn)}`
                                    : ''}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      )}

                      {mensajeReserva && (
                        <div className={`mt-2 rounded-md px-3 py-2 text-xs font-semibold ${
                          mensajeReserva.tipo === 'ok'
                            ? 'bg-[#E8FF47]/40 text-[#0A0A0A]'
                            : 'bg-red-100 text-red-800'
                        }`}>
                          {mensajeReserva.texto}
                        </div>
                      )}

                      {cargandoHorarios ? (
                        <p className="mt-2 text-xs text-[#666]">Cargando horarios...</p>
                      ) : errorHorarios ? (
                        <p className="mt-2 text-xs font-semibold text-red-800">{errorHorarios}</p>
                      ) : horarios.length === 0 ? (
                        <p className="mt-2 text-xs text-[#666]">Sin horarios disponibles por ahora</p>
                      ) : (
                        <div className="mt-2 space-y-2">
                          {horarios.map((horario) => {
                            const reservando = reservandoHorarioId === horario.id
                            const fechaProximaRaw = typeof horario.fecha_proxima === 'string'
                              ? new Date(`${horario.fecha_proxima}T00:00:00`)
                              : proximaFecha(horario.dia_semana)
                            const fechaProxima = fechaProximaRaw.toLocaleDateString('es-MX', {
                              day: '2-digit',
                              month: 'short',
                            })
                            const spotsDisponibles = typeof horario.spots_disponibles === 'number'
                              ? Math.max(horario.spots_disponibles, 0)
                              : null
                            const requiereServicioWellness = esWellness
                            const puedeReservarHorario = !requiereServicioWellness || Boolean(servicioSeleccionadoId)

                            return (
                              <button
                                key={horario.id}
                                type="button"
                                onClick={() => void reservarHorario(negocio, horario)}
                                disabled={reservando || !puedeReservarHorario}
                                className="flex w-full items-center justify-between rounded-md border border-[#E5E5E5] bg-white px-3 py-2 text-left transition-colors hover:border-[#6B4FE8] disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                <span className="flex flex-col">
                                  <span className="text-sm font-semibold text-[#0A0A0A]">
                                    {DIA_LABELS[horario.dia_semana]} · {formatHora(horario.hora_inicio)} - {formatHora(horario.hora_fin)}
                                  </span>
                                  {horario.tipo_clase_genero === 'mujeres' && (
                                    <span className="mt-1 inline-flex w-fit items-center rounded-full bg-[#F6E6FF] px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-[#9B2FB0]">
                                      Solo mujeres ♀
                                    </span>
                                  )}
                                  {horario.tipo_clase_genero === 'hombres' && (
                                    <span className="mt-1 inline-flex w-fit items-center rounded-full bg-[#E0ECFF] px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-[#1D4ED8]">
                                      Solo hombres ♂
                                    </span>
                                  )}
                                  <span className="text-xs text-[#666]">
                                    Próxima fecha: {fechaProxima}
                                  </span>
                                  {!esWellness && horario.nombre_coach && (
                                    <span className="text-xs text-[#666]">
                                      Coach: {horario.nombre_coach}
                                    </span>
                                  )}
                                  {!esWellness && horario.tipo_clase && (
                                    <span className="text-xs text-[#666]">
                                      Tipo de clase: {horario.tipo_clase}
                                    </span>
                                  )}
                                  <span className="text-xs text-[#666]">
                                    Spots disponibles: {spotsDisponibles !== null ? spotsDisponibles : 'N/D'}
                                  </span>
                                </span>
                                <span className="ml-3 shrink-0 text-xs font-bold text-[#6B4FE8]">
                                  {reservando
                                    ? 'Reservando...'
                                    : !puedeReservarHorario
                                      ? 'Selecciona servicio'
                                      : 'Reservar'}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
      {requiereMembresia && (
        <div className="fixed bottom-0 left-0 right-0 z-50 border-t-2 border-[#E8FF47] bg-[#0A0A0A] p-4">
          <button
            type="button"
            onClick={() => router.push('/planes')}
            className="w-full rounded-full bg-[#E8FF47] py-3 text-base font-black text-[#0A0A0A] transition-colors hover:bg-[#d8ef3f]"
          >
            🔒 Activar mi plan
          </button>
        </div>
      )}
    </div>
  )
}
