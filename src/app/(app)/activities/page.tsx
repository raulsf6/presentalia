import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { I18nProvider } from "@/components/I18nProvider";
import { InventoryBrowser } from "@/components/InventoryBrowser";
import { PageSkeleton } from "@/components/PageSkeleton";
import { loadInventory } from "@/lib/activities/activity-inventory";
import { getSessionUser } from "@/lib/auth/auth";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";
import { listAccessibleTalks } from "@/lib/talks/membership";

/**
 * The user's activity inventory: every activity definition they own, with the
 * talks each is assigned to. Definitions are created here directly or picked
 * up automatically when created inside a talk, and can be assigned to any
 * talk the user manages.
 */
export default function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<{ talk?: string | string[] }>;
}) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <InventoryContent searchParams={searchParams} />
    </Suspense>
  );
}

async function InventoryContent({
  searchParams,
}: {
  searchParams: Promise<{ talk?: string | string[] }>;
}) {
  const user = await getSessionUser();
  if (!user) {
    redirect("/login");
  }
  if (user.role === "attendee") {
    notFound();
  }

  const [items, accessibleTalks, query] = await Promise.all([
    loadInventory(user.id),
    listAccessibleTalks(user.id, user.role),
    searchParams,
  ]);
  const talks = accessibleTalks
    .filter((talk) => user.role === "admin" || talk.createdBy === user.id)
    .map((talk) => ({ id: talk.id, name: talk.name }));
  const preselectedTalkId = typeof query.talk === "string" ? query.talk : null;
  const preselectedTalk =
    talks.find((talk) => talk.id === preselectedTalkId) ?? null;

  const locale = await getLocale();
  const t = createTranslator(locale);

  const serializedItems = items.map((item) => ({
    id: item.id,
    type: item.type,
    question: item.question,
    createdAt: item.createdAt.toISOString(),
    assignments: item.assignments,
  }));

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-2xl px-6 py-12">
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="font-display text-ink text-2xl">
              {t("inventory.title")}
            </h1>
            <p className="text-muted mt-1 text-sm font-semibold">
              {t("inventory.subtitle")}
            </p>
          </div>
          <Link href="/activities/new" className="btn btn-small w-fit shrink-0">
            {t("inventory.new")}
          </Link>
        </div>

        <InventoryBrowser
          items={serializedItems}
          talks={talks}
          preselectedTalk={preselectedTalk}
        />
      </main>
    </I18nProvider>
  );
}
