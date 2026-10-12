import { NextResponse } from "next/server";

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export function serverError(err: unknown) {
  console.error(err);
  return jsonError(err instanceof Error ? err.message : "Something went wrong", 500);
}
