/**
 * Help choosing a canvas, shared by the order page and the canvas printing
 * page: a short label, what each canvas is best for, and when it's worth
 * choosing. Only claims from each canvas's own description; canvases added
 * later show their blurb instead.
 */
export interface CanvasAdvice {
  tag: string;
  bestFor: string;
  /** When it's the right pick, in plain words (landing page). */
  choose: string;
  recommended?: boolean;
}

export const CANVAS_ADVICE: Record<string, CanvasAdvice> = {
  "datajet-polycotton-canvas": {
    tag: "Great everyday option",
    bestFor: "Ideal for everyday photographs, decorative prints and larger print runs.",
    choose: "Our value canvas: a bright-white polyester-cotton blend with a smooth matt coating. A sound choice for décor, gifts and larger quantities where price matters most.",
  },
  "hahnemuhle-photo-canvas": {
    tag: "Great everyday option",
    bestFor: "Ideal for family photographs, portraits and photographic prints, with a fine, uniform surface.",
    choose: "A Hahnemuhle canvas made for photographs, with a fine, uniform surface. Hahnemuhle places it a step below Daguerre; a good middle ground for portraits and family photos.",
  },
  "hahnemuhle-daguerre-canvas": {
    tag: "Premium recommendation",
    bestFor: "Ideal for fine art photography, detailed imagery and exhibition-quality prints: our finest, most consistent surface.",
    choose: "Our finest, most consistent surface, with crisp detail and strong blacks. Acid- and lignin-free for longevity: worth it for fine art, detailed images and pieces you want to last.",
    recommended: true,
  },
  "hahnemuhle-artist-canvas": {
    tag: "Traditional artist texture",
    bestFor: "Ideal for painting reproductions and artworks that benefit from a traditional woven canvas texture.",
    choose: "A coarse, visible weave and a natural-white tone with no optical brighteners. Choose it when the texture should read like a painted canvas.",
  },
  "hahnemuhle-metallic-canvas": {
    tag: "Special metallic finish",
    bestFor: "Ideal for architectural photography, cityscapes and images that benefit from a distinctive metallic sheen.",
    choose: "A silvery, high-gloss shimmer. Striking on architecture, night and city-light scenes, water, ice and glass; less suited to soft, matt looks.",
  },
};
