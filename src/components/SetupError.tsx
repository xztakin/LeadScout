export function SetupError({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
      <p className="font-medium">LeadScout isn&apos;t set up yet</p>
      <p className="mt-1">{message}</p>
      <p className="mt-2 text-amber-800">See the Setup section of the README.</p>
    </div>
  );
}
