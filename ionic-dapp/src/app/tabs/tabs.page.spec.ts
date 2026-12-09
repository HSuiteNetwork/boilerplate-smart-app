/**
 * TabsPage — the starter's two-tab shell (Home + Example).
 *
 * IonicModule.forRoot() supplies the Ionic runtime, the connect-angular stubs
 * keep the wallet services offline, and the template override skips the heavy
 * chrome (navbar, <hsuite-wallet-button>) — the runtime tabs[] array is the
 * contract under test.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterTestingModule } from '@angular/router/testing';
import { IonicModule } from '@ionic/angular';

import { TabsPage } from './tabs.page';
import { connectAngularTestProviders } from '../testing/connect-angular-stubs';

describe('TabsPage', () => {
  let component: TabsPage;
  let fixture: ComponentFixture<TabsPage>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TabsPage, RouterTestingModule, IonicModule.forRoot()],
      providers: [...connectAngularTestProviders()],
    })
      .overrideComponent(TabsPage, { set: { template: '<ng-content/>' } })
      .compileComponents();

    fixture = TestBed.createComponent(TabsPage);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('exposes the Home + Example tabs, with Example hosting the mounted app', () => {
    expect(component.tabs.map((t) => t.id)).toEqual(['home', 'example']);
    expect(component.tabs.map((t) => t.path)).toEqual(['/tabs/home', '/tabs/example']);
  });
});
