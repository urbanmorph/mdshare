// The site's photos (public/img/people): each at two widths, as avif and webp, with a jpg of the
// larger width for browsers that know neither. Photo.astro renders them.

export const PHOTOS = {
  "asha-desk": { widths: [448, 896], ratio: [4, 5], alt: "A woman working on her laptop at a sunny desk by a window" },
  "daniel-workshop": { widths: [448, 896], ratio: [4, 5], alt: "A man working on his laptop in a bright workshop" },
  "helen-kitchen": { widths: [448, 896], ratio: [4, 5], alt: "A woman smiling at her tablet at a kitchen table" },
  "page-notes": { widths: [672, 1344], ratio: [3, 2], alt: "A hand making a pencil note on a printed page" },
  "phone-invite": { widths: [510, 1020], ratio: [3, 2], alt: "A hand holding a phone over a desk, a notification on its screen" },
  "sheet-handover": { widths: [576, 1152], ratio: [3, 2], alt: "Two people passing a printed sheet across a desk" },
} as const;

export type PhotoName = keyof typeof PHOTOS;

/** The srcset of each format, the fallback, and the fallback's size (which gives the shape). */
export function photoSources(name: PhotoName) {
  const { widths, ratio } = PHOTOS[name];
  const set = (ext: string) => widths.map((w) => `/img/people/${name}-${w}.${ext} ${w}w`).join(", ");
  const width = widths[1];
  return { avif: set("avif"), webp: set("webp"), src: `/img/people/${name}-${width}.jpg`, width, height: (width * ratio[1]) / ratio[0] };
}
