export const REDUCED_MOTION_STORAGE_KEY = "yanzhou:ui:reduced-motion";

export type MotionPreference = "system" | "reduced";

/** 读取应用内减少动态偏好（localStorage 字符串到枚举的纯函数）。 */
export function parseMotionPreference(raw: string | null | undefined): MotionPreference {
  return raw === "1" || raw === "reduced" || raw === "true" ? "reduced" : "system";
}

/** 综合用户显式覆盖与系统 prefers-reduced-motion 判定最终是否减少动态。 */
export function resolveReducedMotion(preference: MotionPreference, systemPrefersReduced: boolean): boolean {
  return preference === "reduced" || systemPrefersReduced;
}
