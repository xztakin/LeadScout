import type { BusinessSettings } from "@/lib/types";

/** Plain-language description of the business shared by the classifier and response prompts. */
export function businessContext(settings: BusinessSettings): string {
  return [
    `Business name: ${settings.business_name}`,
    settings.business_type && `Business type: ${settings.business_type}`,
    settings.website && `Website: ${settings.website}`,
    settings.home_location && `Based in: ${settings.home_location}`,
    `Service radius: about ${settings.service_radius_miles} miles from home base`,
    settings.travel_radius_miles > settings.service_radius_miles &&
      `Also travels up to about ${settings.travel_radius_miles} miles for worthwhile jobs (requests that far away are still leads)`,
    settings.priority_locations.length > 0 && `Priority areas: ${settings.priority_locations.join(", ")}`,
    settings.services_offered.length > 0 && `Services offered: ${settings.services_offered.join(", ")}`,
    settings.business_description && `About: ${settings.business_description}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function today(now = new Date()): string {
  return now.toLocaleDateString("en-CA"); // YYYY-MM-DD
}
