import type { Locator, Page } from "playwright";

const between = (min: number, max: number) => min + Math.random() * (max - min);

/** Short wheel bursts covering less than a screen keep virtualized posts in view. */
export async function scrollFacebookFeed(page: Page, feed: Locator): Promise<void> {
  const [width, height, before] = await page.evaluate(() => [window.innerWidth, window.innerHeight, window.scrollY]);
  const box = await feed.boundingBox().catch(() => null);
  const x = Math.min(Math.max((box ? box.x + box.width / 2 : width / 2) + between(-35, 35), 1), width - 1);
  const y = Math.min(Math.max(height / 2 + between(-50, 50), 1), height - 1);
  await page.mouse.move(x, y, { steps: Math.round(between(4, 9)) });

  const distance = Math.round(height * between(0.65, 0.9));
  const bursts = Math.floor(between(3, 6));
  let remaining = distance;
  for (let i = 0; i < bursts; i++) {
    const step = i === bursts - 1 ? remaining : Math.round(remaining / (bursts - i) * between(0.8, 1.2));
    await page.mouse.wheel(0, step);
    remaining -= step;
    await page.waitForTimeout(Math.round(between(100, 240)));
  }
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => window.scrollY);
  if (after === before) {
    await page.evaluate((dy) => window.scrollBy({ top: dy, behavior: "smooth" }), distance);
    await page.waitForTimeout(500);
  }
}

export async function pauseToRead(page: Page): Promise<void> {
  await page.waitForTimeout(Math.round(between(1500, 2800)));
}
