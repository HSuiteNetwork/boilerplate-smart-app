/**
 * Website smoke-render specs.
 *
 * The marketing site is a single placeholder landing page (HomePage at `/`);
 * legacy child routes redirect to `/`. The specs instantiate the remaining
 * pages to catch template-parse / DI regressions.
 */
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { IonicModule } from '@ionic/angular';

import { WebsitePage } from './website.page';
import { HomePage } from './home/home.page';

describe('Website pages — smoke render', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [WebsitePage, HomePage],
      imports: [IonicModule.forRoot(), RouterTestingModule],
      providers: [provideHttpClient(), provideHttpClientTesting()],
      schemas: [CUSTOM_ELEMENTS_SCHEMA],
    }).compileComponents();
  });

  it('WebsitePage (shell) renders', () => {
    const fixture = TestBed.createComponent(WebsitePage);
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('HomePage renders the landing hero + CTA', () => {
    const fixture = TestBed.createComponent(HomePage);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector('.hero-title')?.textContent?.trim()).toBeTruthy();
    expect(el.querySelector('a.cta')).toBeTruthy();
  });
});
