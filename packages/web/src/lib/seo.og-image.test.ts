import {
  DEFAULT_OG_IMAGE,
  SITE_URL,
  buildBlogPostMetadata,
  buildPageMetadata,
  ogImagesFor,
  type Locale,
  type PageMeta,
} from "./seo";

const META: Record<Locale, PageMeta> = {
  pl: { title: "Przewodnik", description: "Opis" },
  en: { title: "Guide", description: "Description" },
  ru: { title: "Гайд", description: "Описание" },
};

const POST = {
  slug: "terminy-vat-jpk-v7-2026",
  title: "Terminy VAT",
  description: "Kiedy złożyć JPK_V7",
  status: "published" as const,
  publishedAt: "2026-01-10",
  updatedAt: "2026-02-01",
};
/** The union return type only exposes `alternates`/`robots` on one branch each. */
type IndexingFields = { alternates?: { canonical: string }; robots?: unknown };

const TRANSLATIONS = [{ locale: "pl" as Locale, slug: POST.slug }];

describe("DEFAULT_OG_IMAGE", () => {
  it("is the absolute 1200x630 site card with alt text", () => {
    expect(DEFAULT_OG_IMAGE).toEqual({
      url: `${SITE_URL}/opengraph-image`,
      width: 1200,
      height: 630,
      alt: expect.any(String),
    });
    expect(DEFAULT_OG_IMAGE.alt.length).toBeGreaterThan(0);
  });
});

describe("ogImagesFor", () => {
  it("falls back to the site default when there is no image", () => {
    expect(ogImagesFor(undefined)).toEqual([DEFAULT_OG_IMAGE]);
    expect(ogImagesFor(null)).toEqual([DEFAULT_OG_IMAGE]);
    expect(ogImagesFor("")).toEqual([DEFAULT_OG_IMAGE]);
  });

  it("makes a site-relative image absolute", () => {
    expect(ogImagesFor("/blog/x/cover.png", "Cover")).toEqual([
      { url: `${SITE_URL}/blog/x/cover.png`, alt: "Cover" },
    ]);
  });

  it("keeps an absolute image URL as is", () => {
    expect(ogImagesFor("https://cdn.example.com/a.png", "A")).toEqual([
      { url: "https://cdn.example.com/a.png", alt: "A" },
    ]);
  });
});

describe("buildPageMetadata og:image", () => {
  it("always emits an og:image (an openGraph override drops the parent image)", () => {
    const md = buildPageMetadata(META, "/guide/ksef", "pl");
    expect(md.openGraph.images).toEqual([DEFAULT_OG_IMAGE]);
  });

  it("leaves images unset for a segment with its own opengraph-image file", () => {
    const md = buildPageMetadata(META, "/pricing", "pl", { ownOgImage: true });
    // The key must be absent, not undefined: Next applies the file-based image
    // only when the segment's openGraph has no `images` property at all.
    expect(Object.prototype.hasOwnProperty.call(md.openGraph, "images")).toBe(
      false,
    );
  });

  it("lets twitter inherit the page title, description and image from openGraph", () => {
    const md = buildPageMetadata(META, "/guide/ksef", "en");
    expect(md.twitter).toEqual({ card: "summary_large_image" });
  });
});

describe("buildBlogPostMetadata", () => {
  it("emits og:image = site default when the post has no image of its own", () => {
    const md = buildBlogPostMetadata(POST, TRANSLATIONS, "pl");
    expect(md.openGraph.images).toEqual([DEFAULT_OG_IMAGE]);
    expect(md.openGraph.type).toBe("article");
  });

  it("prefers the frontmatter ogImage, then coverImage", () => {
    expect(
      buildBlogPostMetadata(
        { ...POST, ogImage: "/og.png", coverImage: "/cover.png" },
        TRANSLATIONS,
        "pl",
      ).openGraph.images,
    ).toEqual([{ url: `${SITE_URL}/og.png`, alt: POST.title }]);
    expect(
      buildBlogPostMetadata(
        { ...POST, coverImage: "/cover.png" },
        TRANSLATIONS,
        "pl",
      ).openGraph.images,
    ).toEqual([{ url: `${SITE_URL}/cover.png`, alt: POST.title }]);
  });

  it("points og:url at the localized article and carries article dates", () => {
    const md = buildBlogPostMetadata(
      POST,
      [{ locale: "en", slug: POST.slug }],
      "en",
    );
    expect(md.openGraph.url).toBe(`/en/blog/${POST.slug}`);
    expect(md.openGraph.publishedTime).toBe("2026-01-10");
    expect(md.openGraph.modifiedTime).toBe("2026-02-01");
  });

  it("keeps twitter consistent: inherits the article title and image from openGraph", () => {
    const md = buildBlogPostMetadata(POST, TRANSLATIONS, "pl");
    expect(md.twitter).toEqual({ card: "summary_large_image" });
  });

  it("published posts get hreflang alternates; drafts get noindex", () => {
    const published: IndexingFields = buildBlogPostMetadata(
      POST,
      TRANSLATIONS,
      "pl",
    );
    expect(published.alternates?.canonical).toBe(`/blog/${POST.slug}`);
    expect(published.robots).toBeUndefined();

    const draft: IndexingFields & { openGraph: { images: unknown } } =
      buildBlogPostMetadata({ ...POST, status: "draft" }, TRANSLATIONS, "pl");
    expect(draft.alternates).toBeUndefined();
    expect(draft.robots).toEqual({ index: false, follow: false });
    expect(draft.openGraph.images).toEqual([DEFAULT_OG_IMAGE]);
  });
});
