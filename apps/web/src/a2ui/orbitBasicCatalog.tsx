import React from "react";
import { createComponentImplementation, type ReactCatalogComponent } from "@a2ui/react";
import { basicCatalog, Catalog, IconApi } from "@a2ui/web_core/v1_0";
import { resolveA2uiLucideIcon } from "./iconMap.js";

export const OrbitA2uiIconImpl = createComponentImplementation(
  IconApi,
  ({ props }) => {
    const rawName = props.name as string | { svgPath?: string } | undefined;
    const isSvgPath =
      typeof rawName === "object" &&
      rawName !== null &&
      typeof rawName.svgPath === "string";

    if (isSvgPath && rawName.svgPath) {
      return (
        <span
          className="inline-flex items-center justify-center shrink-0 align-middle"
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            verticalAlign: "middle",
            width: "var(--a2ui-icon-size, 20px)",
            height: "var(--a2ui-icon-size, 20px)",
            color: "var(--a2ui-icon-color, var(--a2-accent))",
          }}
          aria-hidden="true"
        >
          <svg viewBox="0 0 24 24" className="w-[18px] h-[18px] fill-current">
            <path d={rawName.svgPath} />
          </svg>
        </span>
      );
    }

    const iconKey = typeof rawName === "string" ? rawName : "info";
    const LucideComp = resolveA2uiLucideIcon(iconKey);

    return (
      <span
        className="inline-flex items-center justify-center shrink-0 align-middle"
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          verticalAlign: "middle",
          width: "var(--a2ui-icon-size, 20px)",
          height: "var(--a2ui-icon-size, 20px)",
          color: "var(--a2ui-icon-color, var(--a2-accent))",
        }}
        data-a2ui-icon={iconKey}
        aria-hidden="true"
      >
        <LucideComp size={17} strokeWidth={2} />
      </span>
    );
  },
);

const patchedComponents: ReactCatalogComponent[] = [
  ...basicCatalog.components.values(),
].map((comp) =>
  comp.name === "Icon"
    ? OrbitA2uiIconImpl
    : (comp as unknown as ReactCatalogComponent),
);

export const orbitBasicCatalog: Catalog<ReactCatalogComponent> = (
  basicCatalog as unknown as Catalog<ReactCatalogComponent>
).withEntries(patchedComponents, [...basicCatalog.functions.values()]);
