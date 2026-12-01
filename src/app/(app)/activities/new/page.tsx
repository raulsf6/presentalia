import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { BackLink } from "@/components/BackLink";
import { I18nProvider } from "@/components/I18nProvider";
import { PageSkeleton } from "@/components/PageSkeleton";
import {
  ArrowRightIcon,
  ChartIcon,
  CloudIcon,
  QuizIcon,
  TextIcon,
} from "@/components/icons";
import { getSessionUser } from "@/lib/auth/auth";
import type { MessageKey } from "@/lib/i18n/dictionaries/en";
import { getLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translate";

const TYPES: ReadonlyArray<{
  href: "poll" | "quiz" | "text" | "cloud";
  label: MessageKey;
  detail: MessageKey;
  icon: typeof ChartIcon;
  box: string;
}> = [
  {
    href: "poll",
    label: "activity.type.poll",
    detail: "activities.detail.poll",
    icon: ChartIcon,
    box: "bg-coral text-ink",
  },
  {
    href: "quiz",
    label: "activity.type.quiz",
    detail: "activities.detail.quiz",
    icon: QuizIcon,
    box: "bg-green text-white",
  },
  {
    href: "text",
    label: "activity.type.text",
    detail: "activities.detail.text",
    icon: TextIcon,
    box: "bg-amber text-ink",
  },
  {
    href: "cloud",
    label: "activity.type.cloud",
    detail: "activities.detail.cloud",
    icon: CloudIcon,
    box: "bg-tan text-ink",
  },
];

/** Choose what to create in the inventory; nothing is assigned to a talk yet. */
export default function NewInventoryActivityPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NewInventoryActivityContent />
    </Suspense>
  );
}

async function NewInventoryActivityContent() {
  const user = await getSessionUser();
  if (!user) {
    redirect("/login");
  }
  if (user.role === "attendee") {
    notFound();
  }

  const locale = await getLocale();
  const t = createTranslator(locale);

  return (
    <I18nProvider locale={locale}>
      <main className="mx-auto w-full max-w-2xl px-6 py-12">
        <div className="mb-8 flex items-start gap-3">
          <BackLink href="/activities" label={t("inventory.backToLibrary")} />
          <div className="min-w-0">
            <h1 className="font-display text-ink text-2xl">
              {t("inventory.new")}
            </h1>
            <p className="text-muted mt-1 text-sm font-semibold">
              {t("inventory.newSubtitle")}
            </p>
          </div>
        </div>
        <section className="flex flex-col gap-3">
          <h2 className="section-label">{t("activities.types")}</h2>
          {TYPES.map(({ href, label, detail, icon: Icon, box }) => (
            <Link
              key={href}
              href={`/activities/new/${href}`}
              className="card card-hover flex items-center gap-4 p-4"
            >
              <span
                className={`border-ink shadow-hard-sm flex size-11 shrink-0 items-center justify-center rounded-lg border-[2.5px] ${box}`}
              >
                <Icon className="size-5" />
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-ink font-bold">{t(label)}</span>
                <span className="text-muted text-xs font-semibold">
                  {t(detail)}
                </span>
              </span>
              <span className="text-muted ml-auto inline-flex shrink-0 items-center gap-1 text-sm font-bold">
                {t("activities.create")}
                <ArrowRightIcon className="size-4 shrink-0" />
              </span>
            </Link>
          ))}
        </section>
      </main>
    </I18nProvider>
  );
}
