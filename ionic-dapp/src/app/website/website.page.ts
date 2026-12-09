import { Component, OnInit, OnDestroy, ViewEncapsulation, inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Subject, takeUntil } from 'rxjs';
import { filter } from 'rxjs/operators';

/**
 * Marketing-site shell.
 *
 * Renders the shared navbar + footer with a router-outlet between them.
 * Encapsulation is `None` so the shared SCSS in `./website.page.scss` cascades
 * into the child routes.
 */
@Component({
  standalone: false,
  selector: 'app-website',
  templateUrl: './website.page.html',
  styleUrls: ['./website.page.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class WebsitePage implements OnInit, OnDestroy {
  mobileMenuOpen = false;

  private readonly router = inject(Router);
  private readonly destroy$ = new Subject<void>();
  private observer: IntersectionObserver | null = null;

  toggleMenu(): void {
    this.mobileMenuOpen = !this.mobileMenuOpen;
  }

  /** Close the mobile menu. Extracted into a method so inline `false` returns do
   *  not accidentally prevent default on external anchor navigation. */
  closeMobileMenu(): void {
    this.mobileMenuOpen = false;
  }

  ngOnInit(): void {
    // Close mobile menu on every successful nav, scroll to top.
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntil(this.destroy$),
      )
      .subscribe(() => {
        this.mobileMenuOpen = false;
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        // Re-wire scroll-reveal observers, new page = new `.animate-on-scroll`
        // nodes in the DOM. Wait a tick for the route's view to render.
        setTimeout(() => this.armScrollReveal(), 60);
      });

    setTimeout(() => this.armScrollReveal(), 150);
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Reveal `.animate-on-scroll` blocks on first viewport intersection.
   * Re-armed on every NavigationEnd so newly-mounted nodes get observed.
   */
  private armScrollReveal(): void {
    this.observer?.disconnect();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('visible');
            this.observer?.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08 },
    );
    document.querySelectorAll('.animate-on-scroll').forEach((el) => this.observer?.observe(el));
  }
}
