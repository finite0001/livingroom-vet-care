import { Logo } from "@/components/Logo";
import { usePracticeFacts } from "@/shared/use-practice-facts";
import { mainMenu } from "@/config/public-site";
import React, { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Menu, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const Header = React.forwardRef<HTMLElement>((_, ref) => {
  const { practice, visitButtonLabel } = usePracticeFacts();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 24);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  const isActive = (href: string) => {
    if (href === "/") return pathname === "/";
    return pathname === href || pathname.startsWith(href + "/");
  };

  return (
    <>
      <a href="#main-content" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:bg-primary focus:text-primary-foreground focus:rounded-lg focus:text-sm focus:font-medium">
        Skip to main content
      </a>
      <header ref={ref} className="fixed top-0 left-0 right-0 z-50 bg-cream-light/95 backdrop-blur-md border-b border-border">
        <div
          className={cn(
            "container flex items-center justify-between transition-[height] duration-200 ease-out motion-reduce:transition-none",
            scrolled ? "h-16" : "h-20"
          )}
        >
        {/* Logo */}
        <Logo />

        {/* Desktop Navigation */}
        <nav className="hidden lg:flex items-center gap-8" aria-label="Main navigation">
          {mainMenu.map((link) => (
            <Link
              key={link.href}
              to={link.href}
              aria-current={isActive(link.href) ? "page" : undefined}
              className={cn(
                "text-sm font-medium transition-colors",
                isActive(link.href)
                  ? "text-primary"
                  : "text-charcoal hover:text-primary"
              )}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        {/* Desktop Actions */}
        <div className="hidden lg:flex items-center gap-4">
          <Button asChild variant="default" size="default">
            <Link to={practice.contactPath}>
              {visitButtonLabel}
            </Link>
          </Button>
        </div>

        {/* Mobile Menu Button */}
        <button
          className="lg:hidden p-2 text-charcoal"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          aria-label="Toggle menu"
          aria-expanded={mobileMenuOpen}
          aria-controls="mobile-main-navigation"
        >
          {mobileMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
        </button>
      </div>

      {/* Mobile Menu */}
      {mobileMenuOpen && (
        <div className="lg:hidden bg-cream-light border-t border-border animate-fade-in">
          <nav id="mobile-main-navigation" className="container py-6 flex flex-col gap-4" aria-label="Mobile main navigation">
            {mainMenu.map((link) => (
              <Link
                key={link.href}
                to={link.href}
                aria-current={isActive(link.href) ? "page" : undefined}
                className={cn(
                  "text-base font-medium transition-colors py-2",
                  isActive(link.href)
                    ? "text-primary"
                    : "text-charcoal hover:text-primary"
                )}
                onClick={() => setMobileMenuOpen(false)}
              >
                {link.label}
              </Link>
            ))}
            <hr className="border-border my-2" />
            <Link to={practice.contactPath} onClick={() => setMobileMenuOpen(false)}>
              <Button variant="default" size="lg" className="mt-2 w-full">
                {visitButtonLabel}
              </Button>
            </Link>
          </nav>
        </div>
      )}
      </header>
    </>
  );
});

Header.displayName = "Header";

export default Header;
