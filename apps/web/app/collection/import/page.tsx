import type { Metadata } from "next";
import { PhotoImportScreen } from "@/components/collection/PhotoImportScreen";

export const metadata: Metadata = {
  title: "Import from photo",
  description: "Add bottles from one photo of your fragrance collection.",
};

export default function CollectionImportPage() {
  return <PhotoImportScreen />;
}
