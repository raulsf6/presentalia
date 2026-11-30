import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import Link from "next/link";

import { ActivityTypeBadge } from "@/components/ActivityTypeBadge";
import { I18nProvider } from "@/components/I18nProvider";
import { InventoryItemActions } from "@/components/InventoryItemActions";
import { PageSkeleton } from "@/components/PageSkeleton";
import { getSessionUser } from "@/lib/auth/auth";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator, formatDate } from "@/lib/i18n/translate";
import { loadInventory } from "@/lib/activities/activity-inventory";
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

  const locale = await getLocale();
  const t = createTranslator(locale);

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-2xl px-6 py-12">
        <div className="mb-8 flex items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-ink text-2xl">
              {t("inventory.title")}
            </h1>
            <p className="text-muted mt-1 text-sm font-semibold">
              {t("inventory.subtitle")}
            </p>
          </div>
          <Link href="/activities/new" className="btn btn-small shrink-0">
            {t("inventory.new")}
          </Link>
        </div>

        {items.length === 0 ? (
          <p className="empty">{t("inventory.empty")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {items.map((item) => (
              <li key={item.id} className="card flex flex-col gap-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <ActivityTypeBadge type={item.type} />
                  <span className="text-ink font-bold">{item.question}</span>
                  <span className="text-muted ml-auto shrink-0 text-xs font-bold">
                    {formatDate(locale, item.createdAt, {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                    })}
                  </span>
                </div>
                <p className="text-muted text-xs font-semibold">
                  {item.assignments.length === 0
                    ? t("inventory.unassigned")
                    : t("inventory.assignedTo", {
                        talks: item.assignments
                          .map((assignment) => assignment.talkName)
                          .join(", "),
                      })}
                </p>
                <InventoryItemActions
                  activityId={item.id}
                  talks={talks}
                  preselectedTalkId={preselectedTalkId}
                />
              </li>
            ))}
          </ul>
        )}
      </main>
    </I18nProvider>
  );
}
