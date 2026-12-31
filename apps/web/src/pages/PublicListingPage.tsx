import type { PublicListingResponse } from "@agentsales/api/contracts";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useParams } from "react-router";
import { displayWhatsapp, whatsappLink } from "../components/listing/listing-page-format.js";
import { TourDialog } from "../components/tour/TourDialog.js";
import { isPublicPageMissing, usePublicListing } from "../queries/listing-page.js";
import "./public-listing.css";

// F13-T04 (spec F13 §2, ADR-0047): la página pública de una propiedad en `/p/:slug`, sin el marco
// del panel ni sesión. Diseño del prototipo de Huelquén aprobado por el operador: foto grande,
// ficha, galería con visor, recorrido 3D, video aéreo, zona aproximada y WhatsApp. Sus estilos
// viven en `public-listing.css` (la CSP no deja estilos en línea), con su propio claro y oscuro.

type Listing = Extract<PublicListingResponse, { available: true }>;
type Photo = Listing["photos"][number];

const OPERATION_LABEL: Readonly<Record<"sale" | "rent", string>> = {
  sale: "Venta",
  rent: "Arriendo",
};

/** Las cifras de la fila destacada, en este orden; el resto va en «Detalles». */
const KEY_ATTRIBUTES = [
  "dormitorios",
  "banos",
  "sup_util_m2",
  "sup_total_m2",
  "sup_terreno_m2",
  "estacionamientos",
];
const KEY_FIGURES_MAX = 4;

/** El visor de fotos: teclado (← → Esc), anterior y siguiente, y el foco queda dentro. */
function Lightbox({
  photos,
  index,
  onChange,
  onClose,
}: {
  photos: readonly Photo[];
  index: number;
  onChange: (index: number) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const photo = photos[index];
  const go = (step: number) => onChange((index + step + photos.length) % photos.length);

  useEffect(() => {
    closeRef.current?.focus();
    const root = document.documentElement;
    root.classList.add("pp-locked");
    return () => root.classList.remove("pp-locked");
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    } else if (event.key === "Tab") {
      // El foco da la vuelta entre los botones del visor (es modal).
      const buttons = [...(boxRef.current?.querySelectorAll("button") ?? [])];
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
  };

  if (photo === undefined) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: el fondo cierra con el clic; el teclado va en el diálogo.
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc cierra (onKeyDown del diálogo).
    <div
      className="pp-lightbox"
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Foto ${index + 1} de ${photos.length}`}
        className="pp-lightbox-box"
        onKeyDown={onKeyDown}
      >
        <img src={photo.url} alt={photo.alt} className="pp-lightbox-img" />
        <div className="pp-lightbox-bar">
          <button type="button" onClick={() => go(-1)} disabled={photos.length < 2}>
            Anterior
          </button>
          <span aria-live="polite" className="pp-lightbox-count">
            {index + 1} / {photos.length}
          </span>
          <button type="button" onClick={() => go(1)} disabled={photos.length < 2}>
            Siguiente
          </button>
          <button ref={closeRef} type="button" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}

function Gallery({ photos }: { photos: readonly Photo[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const close = () => {
    const last = open;
    setOpen(null);
    // El foco vuelve a la foto que estaba viendo.
    if (last !== null) triggers.current[last]?.focus();
  };
  return (
    <section aria-labelledby="pp-fotos">
      <h2 id="pp-fotos" className="pp-h2">
        Fotos
      </h2>
      <ul className="pp-gallery">
        {photos.map((photo, index) => (
          <li key={photo.url}>
            <button
              type="button"
              ref={(element) => {
                triggers.current[index] = element;
              }}
              onClick={() => setOpen(index)}
              aria-label={`Ver foto ${index + 1} de ${photos.length}`}
            >
              <img
                src={photo.url}
                alt={photo.alt}
                loading="lazy"
                width={photo.width ?? undefined}
                height={photo.height ?? undefined}
              />
            </button>
          </li>
        ))}
      </ul>
      {open !== null && (
        <Lightbox photos={photos} index={open} onChange={setOpen} onClose={close} />
      )}
    </section>
  );
}

function ListingView({ listing }: { listing: Listing }) {
  const [hero] = listing.photos;
  // El recorrido 3D propio (spec F13 §4.5): el visor se pide recién al tocar el botón (D22).
  const [tourOpen, setTourOpen] = useState(false);
  const tourButton = useRef<HTMLButtonElement>(null);
  const hasOwnTour = listing.tour3d.length > 0;
  const place = [listing.comuna, listing.region].filter(Boolean).join(", ");
  const eyebrow = [listing.operation ? OPERATION_LABEL[listing.operation] : null, place]
    .filter(Boolean)
    .join(" · ");
  const keyFigures = KEY_ATTRIBUTES.flatMap((key) => {
    const found = listing.attributes.find((attribute) => attribute.key === key);
    return found ? [found] : [];
  }).slice(0, KEY_FIGURES_MAX);
  const shown = new Set(keyFigures.map((attribute) => attribute.key));
  const details = listing.attributes.filter((attribute) => !shown.has(attribute.key));

  useEffect(() => {
    document.title = listing.title;
  }, [listing.title]);

  return (
    <main className="pp-wrap">
      <section className={hero ? "pp-hero" : "pp-hero pp-hero-solo"}>
        {hero && (
          <img
            src={hero.url}
            alt={hero.alt}
            className="pp-hero-img"
            width={hero.width ?? undefined}
            height={hero.height ?? undefined}
          />
        )}
        <div>
          {eyebrow && <p className="pp-eyebrow">{eyebrow}</p>}
          <h1 className="pp-h1">{listing.title}</h1>
          <p className="pp-price">{listing.price.formatted}</p>
          {listing.highlights && <p className="pp-lead">{listing.highlights}</p>}
        </div>
      </section>

      {keyFigures.length > 0 && (
        <ul aria-label="Ficha" className="pp-specs">
          {keyFigures.map((attribute) => (
            <li key={attribute.key} className="pp-spec">
              <b>{attribute.value}</b>
              <span>{attribute.label}</span>
            </li>
          ))}
        </ul>
      )}

      {details.length > 0 && (
        <section aria-labelledby="pp-detalles">
          <h2 id="pp-detalles" className="pp-h2">
            Detalles
          </h2>
          <dl className="pp-details">
            {details.map((attribute) => (
              <div key={attribute.key}>
                <dt>{attribute.label}</dt>
                <dd>{attribute.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {listing.photos.length > 0 && <Gallery photos={listing.photos} />}

      {(hasOwnTour || listing.tourUrl !== null || listing.aerialVideoUrl !== null) && (
        <div className="pp-extras">
          {hasOwnTour && (
            <section aria-labelledby="pp-tour3d" className="pp-box">
              <h2 id="pp-tour3d" className="pp-h2">
                Recorrido 3D
              </h2>
              <p>
                Recorre la propiedad en 3D desde tu teléfono, como si estuvieras ahí
                {listing.tour3d.length > 1
                  ? ` (${listing.tour3d.map((scene) => scene.name).join(", ")})`
                  : ""}
                .
              </p>
              <button
                ref={tourButton}
                type="button"
                className="pp-btn"
                onClick={() => setTourOpen(true)}
              >
                Ver el recorrido 3D
              </button>
            </section>
          )}
          {listing.tourUrl !== null && (
            <section aria-labelledby="pp-tour" className="pp-box">
              <h2 id="pp-tour" className="pp-h2">
                {hasOwnTour ? "Otro recorrido" : "Recorrido 3D"}
              </h2>
              <p>Recorre la propiedad pieza por pieza desde tu teléfono, sin tener que ir.</p>
              <a
                href={listing.tourUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="pp-btn pp-btn-quiet"
              >
                Abrir el recorrido 3D
                <span className="pp-sr"> (se abre en otra pestaña)</span>
              </a>
            </section>
          )}
          {listing.aerialVideoUrl !== null && (
            <section aria-labelledby="pp-aereo" className="pp-box">
              <h2 id="pp-aereo" className="pp-h2">
                Vista desde el aire
              </h2>
              {/* biome-ignore lint/a11y/useMediaCaption: video aéreo sin voz ni diálogos. */}
              <video
                src={listing.aerialVideoUrl}
                controls
                playsInline
                preload="metadata"
                aria-label="Video aéreo de la propiedad y su entorno"
                className="pp-video"
              />
            </section>
          )}
        </div>
      )}

      <section aria-labelledby="pp-ubicacion" className="pp-location">
        <h2 id="pp-ubicacion" className="pp-h2">
          Ubicación
        </h2>
        {listing.address ? (
          <p>{[listing.address, place].filter(Boolean).join(", ")}</p>
        ) : (
          <p>
            Ubicación aproximada: {place || "a coordinar"}.
            {listing.area !== null &&
              ` La propiedad está dentro de un radio de unos ${listing.area.radiusM.toLocaleString("es-CL")} m de la zona.`}{" "}
            La dirección exacta se entrega al coordinar la visita.
          </p>
        )}
      </section>

      {listing.whatsapp !== null && (
        <section aria-label="Contacto" className="pp-contact">
          <p>
            ¿Te interesa o quieres coordinar una visita? Escribe por WhatsApp al{" "}
            <b className="pp-select">{displayWhatsapp(listing.whatsapp.number)}</b>.
          </p>
          <a
            href={whatsappLink(listing.whatsapp)}
            target="_blank"
            rel="noopener noreferrer"
            className="pp-btn"
          >
            Escribir por WhatsApp
          </a>
        </section>
      )}

      {tourOpen && (
        <TourDialog
          title={listing.title}
          scenes={listing.tour3d}
          onClose={() => {
            setTourOpen(false);
            tourButton.current?.focus();
          }}
        />
      )}
    </main>
  );
}

function Message({ title, children }: { title: string; children?: React.ReactNode }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <main className="pp-wrap pp-message">
      <h1 className="pp-h1">{title}</h1>
      {children}
    </main>
  );
}

/** `/p/:slug`: la página pública de una propiedad (sin sesión). */
export function PublicListingPage() {
  const { slug = "" } = useParams();
  const query = usePublicListing(slug);
  let content: React.ReactNode;
  if (query.isPending) {
    content = (
      <main className="pp-wrap pp-message">
        <p role="status">Cargando la propiedad…</p>
      </main>
    );
  } else if (query.error && isPublicPageMissing(query.error)) {
    content = (
      <Message title="Esta página no existe">
        <p>Revisa el enlace: puede estar mal escrito o la página ya no está publicada.</p>
      </Message>
    );
  } else if (query.error) {
    content = (
      <Message title="No pudimos cargar la propiedad">
        <p>Revisa tu conexión y vuelve a intentarlo.</p>
        <button
          type="button"
          className="pp-btn"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          Volver a intentar
        </button>
      </Message>
    );
  } else if (!query.data.available) {
    content = (
      <Message title="Esta propiedad ya no está disponible">
        <p>Gracias por tu interés.</p>
      </Message>
    );
  } else {
    content = <ListingView listing={query.data} />;
  }
  return <div className="pp">{content}</div>;
}
