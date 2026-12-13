export const formLibraryPath = "/hub/tools/form-library";
export const formVisitsPath = `${formLibraryPath}?tab=visits`;

export function formForProcedure(id: string) {
  return `${formLibraryPath}?procedure=${encodeURIComponent(id)}`;
}
