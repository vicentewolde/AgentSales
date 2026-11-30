import { splitYouTubeText } from "@agentsales/core";
import { cx } from "../ui/styles.js";
import { Avatar, MoreText, PreviewFrame, PreviewVideoBox } from "./parts.js";
import { cutText, type PreviewVideo, YOUTUBE_CUT } from "./preview.js";

/**
 * YouTube (F9.8, ADR-0045): el video con el título arriba y la descripción debajo. El texto se parte
 * como en el publisher (`splitYouTubeText`): la primera línea es el título y el resto, con los
 * hashtags al final, la descripción. Un video vertical o cuadrado de hasta 3 minutos sale como
 * Short y se ve en 9:16; los demás, en 16:9.
 */
export function YouTubePreview({
  label,
  accountName,
  text,
  video,
  draft = false,
}: {
  label: string;
  accountName: string;
  text: string;
  video: PreviewVideo | null;
  draft?: boolean;
}) {
  const { title, description } = splitYouTubeText(text);
  const short = video?.short === true;
  const box = short ? "aspect-[9/16] w-52" : "aspect-video w-full";
  return (
    <PreviewFrame label={label} network={short ? "YouTube (Short)" : "YouTube"} draft={draft}>
      <article className="max-w-lg">
        <p className="mb-2 break-words text-base font-semibold text-fg">
          {title === "" ? <span className="text-danger-700">Sin título</span> : title}
        </p>
        {video === null ? (
          <p
            className={cx(
              "flex items-center justify-center rounded-lg bg-sand p-4 text-center text-sm text-fg-subtle",
              box,
            )}
          >
            Sin video todavía.
          </p>
        ) : (
          <PreviewVideoBox
            video={video}
            label={short ? "Short para YouTube" : "Video para YouTube"}
            className={cx("rounded-lg", box)}
          />
        )}
        <div className="mt-2 flex items-center gap-2">
          <Avatar name={accountName} className="size-8" />
          <p className="truncate text-sm font-semibold text-fg">{accountName}</p>
        </div>
        {description !== "" && (
          <div className="mt-2 rounded-lg bg-canvas p-3">
            <MoreText
              text={description}
              short={cutText(description, YOUTUBE_CUT)}
              more="más"
              subject="la descripción"
              className="text-sm text-fg"
            />
          </div>
        )}
      </article>
    </PreviewFrame>
  );
}
