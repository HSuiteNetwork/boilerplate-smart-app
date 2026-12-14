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

import { CustomerSessionCoordinator } from '@hsuite/native-connect-angular';
import { TabsPage } from './tabs.page';
import { connectAngularTestProviders } from '../testing/connect-angular-stubs';

describe('TabsPage', () => {
  let component: TabsPage;
  let fixture: ComponentFixture<TabsPage>;
  let createCoordinator: jasmine.Spy;

  beforeEach(async () => {
    createCoordinator = jasmine.createSpy('createCoordinator').and.returnValue({});
    await TestBed.configureTestingModule({
      imports: [TabsPage, RouterTestingModule, IonicModule.forRoot()],
      providers: [
        ...connectAngularTestProviders(),
        { provide: CustomerSessionCoordinator, useFactory: () => createCoordinator() },
      ],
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

  it('starts the customer-session coordinator, so a disconnect revokes the bearer (HSTWEBDD-6)', () => {
    expect(createCoordinator).toHaveBeenCalledTimes(1);
  });

  it('exposes the Home + Example tabs, with Example hosting the mounted app', () => {
    expect(component.tabs.map((t) => t.id)).toEqual(['home', 'example']);
    expect(component.tabs.map((t) => t.path)).toEqual(['/tabs/home', '/tabs/example']);
  });
});
