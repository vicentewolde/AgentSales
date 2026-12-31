import { lazy, Suspense } from "react";
import { Link, type RouteObject, useRouteError } from "react-router";
import { Layout } from "./layout/Layout.js";

// Cada página se carga al visitarla (D5 del spec F1): el bundle inicial queda más chico.
// F9.5-T03 (D11): la portada «Hoy» en `/`; la salud del sistema, en `/estado`.
const HomePage = lazy(() =>
  import("./pages/HomePage.js").then((module) => ({ default: module.HomePage })),
);
const StatusPage = lazy(() =>
  import("./pages/StatusPage.js").then((module) => ({ default: module.StatusPage })),
);
const ListingsPage = lazy(() =>
  import("./pages/ListingsPage.js").then((module) => ({ default: module.ListingsPage })),
);
const ImportPage = lazy(() =>
  import("./pages/ImportPage.js").then((module) => ({ default: module.ImportPage })),
);
const ImportRunPage = lazy(() =>
  import("./pages/ImportRunPage.js").then((module) => ({ default: module.ImportRunPage })),
);
const AccountsPage = lazy(() =>
  import("./pages/AccountsPage.js").then((module) => ({ default: module.AccountsPage })),
);
// F9.5-T20: la pantalla previa a Conectar Instagram.
const InstagramConnectPage = lazy(() =>
  import("./pages/InstagramConnectPage.js").then((module) => ({
    default: module.InstagramConnectPage,
  })),
);
const TrackingPage = lazy(() =>
  import("./pages/TrackingPage.js").then((module) => ({ default: module.TrackingPage })),
);
const LoginPage = lazy(() =>
  import("./pages/LoginPage.js").then((module) => ({ default: module.LoginPage })),
);
const InvitationPage = lazy(() =>
  import("./pages/InvitationPage.js").then((module) => ({ default: module.InvitationPage })),
);
const BrokersPage = lazy(() =>
  import("./pages/BrokersPage.js").then((module) => ({ default: module.BrokersPage })),
);
const BrokerPage = lazy(() =>
  import("./pages/BrokerPage.js").then((module) => ({ default: module.BrokerPage })),
);
const MyBrandPage = lazy(() =>
  import("./pages/MyBrandPage.js").then((module) => ({ default: module.MyBrandPage })),
);
const AccountPage = lazy(() =>
  import("./pages/AccountPage.js").then((module) => ({ default: module.AccountPage })),
);
// F9-T17: Contenido (los posts de una marca o corredor).
const PostsPage = lazy(() =>
  import("./pages/PostsPage.js").then((module) => ({ default: module.PostsPage })),
);
const PostDetailPage = lazy(() =>
  import("./pages/PostDetailPage.js").then((module) => ({ default: module.PostDetailPage })),
);
// F9-T21: el plan de ideas de la IA.
const PlanPage = lazy(() =>
  import("./pages/PlanPage.js").then((module) => ({ default: module.PlanPage })),
);
// F9-T18: el calendario de lo programado (posts y avisos).
const CalendarPage = lazy(() =>
  import("./pages/CalendarPage.js").then((module) => ({ default: module.CalendarPage })),
);
// F10-T06: los leads de un corredor.
const LeadsPage = lazy(() =>
  import("./pages/LeadsPage.js").then((module) => ({ default: module.LeadsPage })),
);
// F13-T13 (ADR-0049): los mensajes de Instagram (para el corredor y el registro del día).
const MessagesPage = lazy(() =>
  import("./pages/MessagesPage.js").then((module) => ({ default: module.MessagesPage })),
);
// F13-T04 (ADR-0047): la página pública de una propiedad, sin sesión ni marco del panel.
const PublicListingPage = lazy(() =>
  import("./pages/PublicListingPage.js").then((module) => ({ default: module.PublicListingPage })),
);
const ListingDetailPage = lazy(() =>
  import("./pages/ListingDetailPage.js").then((module) => ({ default: module.ListingDetailPage })),
);

/**
 * Una página que falla al mostrarse, o que no se pudo descargar (por ejemplo, tras reconstruir el
 * panel con la pestaña abierta): un aviso dentro del layout, que conserva el menú y el banner.
 */
function PageError() {
  const error = useRouteError();
  const detail = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="rounded-lg border border-danger-200 bg-danger-50 p-4">
      <p className="font-semibold text-danger-800">Esta página tuvo un problema.</p>
      <p className="mt-1 text-sm text-danger-700">{detail}</p>
      <p className="mt-3 text-sm">
        Recarga la página, o vuelve a{" "}
        <Link
          to="/propiedades"
          className="font-medium text-brand-700 underline underline-offset-2 hover:text-brand-900"
        >
          Propiedades
        </Link>
        .
      </p>
    </div>
  );
}

function NotFound() {
  return <p className="text-fg-muted">Esta página no existe.</p>;
}

/** Las páginas sin sesión (spec F7 §4.11): fuera del layout, sin menú ni banner. */
function Bare({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<p className="p-6 text-fg-muted">Cargando…</p>}>{children}</Suspense>;
}

export const routes: RouteObject[] = [
  {
    path: "entrar",
    element: (
      <Bare>
        <LoginPage />
      </Bare>
    ),
  },
  {
    path: "invitacion",
    element: (
      <Bare>
        <InvitationPage />
      </Bare>
    ),
  },
  {
    path: "p/:slug",
    element: (
      <Bare>
        <PublicListingPage />
      </Bare>
    ),
  },
  {
    element: <Layout />,
    children: [
      {
        // Sin ruta propia: solo atrapa los errores de las páginas, dentro del layout.
        errorElement: <PageError />,
        children: [
          { index: true, element: <HomePage /> },
          { path: "estado", element: <StatusPage /> },
          { path: "propiedades", element: <ListingsPage /> },
          { path: "propiedades/:id", element: <ListingDetailPage /> },
          { path: "importar", element: <ImportPage /> },
          { path: "importar/:id", element: <ImportRunPage /> },
          // Adonde vuelve el OAuth (`/cuentas?conectada=instagram` o `?error=`, spec F3 §4.6).
          { path: "cuentas", element: <AccountsPage /> },
          { path: "cuentas/instagram", element: <InstagramConnectPage /> },
          { path: "seguimiento", element: <TrackingPage /> },
          // F9-T17: Contenido (posts de marca) y el detalle de un post.
          { path: "contenido", element: <PostsPage /> },
          { path: "contenido/:id", element: <PostDetailPage /> },
          // F9-T21: el plan de ideas (`?plan=<id>`).
          { path: "plan", element: <PlanPage /> },
          // F9-T18: el calendario (`?vista=semana|mes&dia=AAAA-MM-DD`).
          { path: "calendario", element: <CalendarPage /> },
          // F10-T06: Leads (`?estado=`).
          { path: "leads", element: <LeadsPage /> },
          { path: "mensajes", element: <MessagesPage /> },
          // F7-T18: Corredores (el administrador) y Mi marca (el corredor).
          { path: "corredores", element: <BrokersPage /> },
          { path: "corredores/:id", element: <BrokerPage /> },
          { path: "mi-marca", element: <MyBrandPage /> },
          // F8-T16: el doble factor de cada usuario.
          { path: "cuenta", element: <AccountPage /> },
          { path: "*", element: <NotFound /> },
        ],
      },
    ],
  },
];
