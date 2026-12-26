import { useId, useState } from "react";
import { cn } from "@/lib/utils";

interface AccordionImage {
  src: string;
  alt: string;
  label: string;
  /** CSS object-position: what stays in view while the panel is narrow. */
  focus?: string;
}

interface ImageAccordionProps {
  images: readonly AccordionImage[];
}

/**
 * Pictures that share one frame; the chosen one stretches open. Panels stack on
 * phones and sit side by side on wider screens. One panel is always open.
 */
const ImageAccordion = ({ images }: ImageAccordionProps) => {
  const [open, setOpen] = useState(0);
  const id = useId();

  return (
    <div className="flex h-[30rem] flex-col gap-3 sm:h-[26rem] sm:flex-row lg:h-[32rem]">
      {images.map((image, index) => (
        <button
          key={image.label}
          type="button"
          aria-label={image.label}
          aria-describedby={`${id}-${index}`}
          aria-pressed={open === index}
          onClick={() => setOpen(index)}
          onFocus={() => setOpen(index)}
          // Touch screens fake a hover before each tap, so only a real mouse counts.
          onPointerEnter={(event) => event.pointerType === "mouse" && setOpen(index)}
          className={cn(
            "min-h-0 relative min-w-0 basis-0 overflow-hidden rounded-xl text-left shadow-card transition-[flex-grow] duration-300 ease-out motion-reduce:transition-none",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            open === index ? "grow-[4]" : "grow"
          )}
        >
          <img id={`${id}-${index}`} src={image.src} alt={image.alt} className="absolute inset-0 h-full w-full object-cover" style={{ objectPosition: image.focus }} />
          <span className="absolute inset-x-0 bottom-0 bg-charcoal/80 px-3 py-2 text-sm font-medium text-cream-light sm:px-4">
            {image.label}
          </span>
        </button>
      ))}
    </div>
  );
};

export default ImageAccordion;
