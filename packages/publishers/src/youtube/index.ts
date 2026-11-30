// YouTube (spec F9.8, ADR-0045): los posts de video de las marcas propias, con la subida resumible.
// Lo que componen el worker y la API.
export { createYouTubeAuth, type YouTubeAuthOptions } from "./auth.js";
export {
  YOUTUBE_API_ORIGIN,
  YOUTUBE_AUTHORIZE_URL,
  YOUTUBE_CATEGORY_ID,
  YOUTUBE_LIMITS,
  YOUTUBE_REFRESH_TIMEOUT_MS,
  YOUTUBE_REQUEST_TIMEOUT_MS,
  YOUTUBE_REVOKE_URL,
  YOUTUBE_STATUS_POLL,
  YOUTUBE_TOKEN_URL,
} from "./constants.js";
export {
  createYouTubeContent,
  type UploadState,
  type VideoStatus,
  type YouTubeContentClient,
  type YouTubeContentOptions,
  type YouTubeVideoResource,
} from "./content.js";
export {
  isYouTubeRefreshRejected,
  isYouTubeTokenRejected,
  youtubeApiError,
  youtubeOAuthError,
} from "./errors.js";
export {
  createYouTubeOperations,
  createYouTubePublisher,
  isYouTubeShort,
  type ReadVideoStream,
  readVideoStream,
  validateYouTubeInput,
  type YouTubePublisherOptions,
  type YouTubePublishNote,
  youtubeLinkOf,
  youtubeResourceOf,
  youtubeVideoOf,
} from "./publisher.js";
