"use client";

import Link from "next/link";
import { useRef } from "react";

import { useT } from "@/components/I18nProvider";
import { Popup } from "@/components/Popup";
import { SlidesManager } from "@/components/SlidesManager";
import {
  ExternalLinkIcon,
  PresentationIcon,
  RemoteIcon,
  UploadIcon,
} from "@/components/icons";

/**
 * Clear labeled actions for a talk's uploaded slides: open the projector view
 * in one click, open the phone remote in one click, or manage/replace the PDF.
 */
export function SlidesActions({
  talkId,
  uploadedLabel,
}: {
  talkId: string;
  uploadedLabel: string | null;
}) {
  const t = useT();
  const upload = useRef<HTMLDialogElement>(null);
  const hasSlides = uploadedLabel !== null;

  if (!hasSlides) {
    return null;
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <a
          href={`/talks/${talkId}/present`}
          target="_blank"
          rel="noreferrer"
          className="btn btn-small"
        >
          <PresentationIcon className="size-4 shrink-0" />
          {t("talk.present")}
          <ExternalLinkIcon className="size-3.5 shrink-0" />
        </a>
        <Link
          href={`/talks/${talkId}/remote`}
          className="btn btn-ghost btn-small"
        >
          <RemoteIcon className="size-4 shrink-0" />
          {t("slides.remote")}
        </Link>
        <button
          type="button"
          onClick={() => upload.current?.showModal()}
          className="btn btn-ghost btn-small"
        >
          <UploadIcon className="size-4 shrink-0" />
          {t("slides.replace")}
        </button>
      </div>

      <Popup ref={upload} title={t("slides.slidesPdf")}>
        <SlidesManager talkId={talkId} uploadedLabel={uploadedLabel} />
      </Popup>
    </>
  );
}
