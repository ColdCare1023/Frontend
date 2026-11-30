import { expect, test } from '@playwright/test'
import { irA } from './helpers'

const roles = [
  {
    boton: 'Químico Farmacéutico',
    rutas: [
      '/dashboard', '/historial', '/alertas', '/trazabilidad', '/guia',
      '/reportes', '/metricas-ia',
    ],
  },
  {
    boton: 'Técnico de Farmacia',
    rutas: ['/dashboard', '/historial', '/alertas', '/trazabilidad', '/guia'],
  },
  {
    boton: 'Administrador',
    rutas: [
      '/dashboard', '/historial', '/alertas', '/trazabilidad', '/guia',
      '/reportes', '/metricas-ia', '/auditoria', '/configuracion-equipos',
      '/usuarios', '/dispositivos', '/dispositivos/FARM-01-CDL', '/estado-servicio',
    ],
  },
  {
    boton: 'Auditor Consulta de registros',
    rutas: [
      '/dashboard', '/historial', '/alertas', '/trazabilidad', '/guia',
      '/reportes', '/metricas-ia', '/auditoria', '/configuracion-equipos',
    ],
  },
] as const

const todasLasRutas = [
  '/dashboard', '/historial', '/alertas', '/trazabilidad', '/guia',
  '/reportes', '/metricas-ia', '/auditoria', '/configuracion-equipos',
  '/usuarios', '/dispositivos', '/dispositivos/FARM-01-CDL', '/estado-servicio',
] as const

async function iniciarSesionDemo(page: import('@playwright/test').Page, boton: string) {
  await page.goto('/login')
  await page.getByRole('button', { name: boton }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
}

test('matriz completa de permisos: 13 rutas protegidas × 4 roles', async ({ page }) => {
  test.setTimeout(240_000)

  for (const perfil of roles) {
    await iniciarSesionDemo(page, perfil.boton)
    const permitidas = new Set<string>(perfil.rutas)

    for (const ruta of todasLasRutas) {
      await irA(page, ruta)
      await expect(page).toHaveURL(new RegExp(`${ruta}$`))
      const sinPermiso = page.getByText('No tienes permiso para ver esta sección.')

      if (permitidas.has(ruta)) {
        await expect(sinPermiso).toHaveCount(0)
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
        if (ruta === '/usuarios') {
          await expect(page.getByRole('columnheader', { name: /^(Acciones|Opciones)$/ })).toBeVisible()
        }
        if (ruta === '/dispositivos') {
          await expect(page.getByRole('button', { name: 'Opciones: FARM-01-CDL' })).toBeVisible()
        }
        if (ruta === '/estado-servicio') {
          await expect(page.getByRole('region', { name: 'Resumen del servicio' })).toBeVisible()
        }
      } else {
        await expect(sinPermiso).toBeVisible()
      }
    }
  }
})

test('pantallas de administración no desbordan viewport en anchos móviles y desktop', async ({ page }) => {
  test.setTimeout(120_000)
  await iniciarSesionDemo(page, 'Administrador')

  const viewports = [
    { width: 1920, height: 1080 },
    { width: 1600, height: 900 },
    { width: 1440, height: 900 },
    { width: 1366, height: 768 },
    { width: 1280, height: 800 },
    { width: 1024, height: 768 },
    { width: 834, height: 1194 },
    { width: 768, height: 1024 },
    { width: 430, height: 932 },
    { width: 393, height: 852 },
    { width: 390, height: 844 },
    { width: 375, height: 812 },
    { width: 320, height: 844 },
  ]
  for (const { width, height } of viewports) {
    await page.setViewportSize({ width, height })
    for (const ruta of ['/usuarios', '/dispositivos', '/dispositivos/FARM-01-CDL?tab=seguridad', '/estado-servicio']) {
      await irA(page, ruta)
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      const dimensiones = await page.evaluate(() => ({
        anchoDocumento: document.documentElement.scrollWidth,
        anchoViewport: document.documentElement.clientWidth,
      }))
      expect(dimensiones.anchoDocumento, `${ruta} a ${width}px`).toBeLessThanOrEqual(
        dimensiones.anchoViewport,
      )
    }
  }
})

test('a 1024 px el riel arranca expandido y ninguna ruta tiene scroll horizontal', async ({ page }) => {
  // El riel con etiquetas (240 px) deja ~784 px al contenido: las rejillas y
  // tablas se calculan con el ancho de la ventana, así que se mide cada ruta.
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1024, height: 768 })

  for (const perfil of roles.filter((r) => r.boton !== 'Químico Farmacéutico')) {
    await iniciarSesionDemo(page, perfil.boton)
    await expect(page.locator('#riel-navegacion')).toHaveAttribute('data-state', 'expandido')
    const rutas = perfil.boton === 'Administrador'
      ? [...perfil.rutas, '/dispositivos/FARM-01-CDL?tab=seguridad']
      : perfil.rutas
    for (const ruta of rutas) {
      await irA(page, ruta)
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
      const desborde = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )
      expect(desborde, `${perfil.boton} ${ruta} a 1024px`).toBeLessThanOrEqual(0)
    }
  }
})

test('gráficas ECharts cargan al entrar al monitoreo, no durante login', async ({ page }) => {
  await page.goto('/login')
  const recursosLogin = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name))
  expect(recursosLogin.some((url) => /echarts/i.test(url))).toBe(false)

  await page.getByRole('button', { name: 'Químico Farmacéutico' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.locator('canvas').first()).toBeVisible()
  await expect.poll(async () => {
    const recursos = await page.evaluate(() => performance.getEntriesByType('resource').map(({ name }) => name))
    return recursos.some((url) => /echarts/i.test(url))
  }).toBe(true)
})
