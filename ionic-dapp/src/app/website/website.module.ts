import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IonicModule } from '@ionic/angular';
import { RouterModule, Routes } from '@angular/router';
import { WebsitePage } from './website.page';

/**
 * Marketing-site routing.
 *
 * Routes:
 *   /            → Home
 *   /why         → redirect to /
 *   /how         → redirect to /
 *   /developers  → redirect to /
 *
 * The platform pitch and developer story live on the main HSuite website; this
 * landing page routes visitors into `/dapp`.
 */
const routes: Routes = [
  {
    path: '',
    component: WebsitePage,
    children: [
      {
        path: '',
        loadChildren: () => import('./home/home.module').then((m) => m.HomeModule),
      },
      { path: 'why',        redirectTo: '', pathMatch: 'full' },
      { path: 'how',        redirectTo: '', pathMatch: 'full' },
      { path: 'developers', redirectTo: '', pathMatch: 'full' },
    ],
  },
];

@NgModule({
  declarations: [WebsitePage],
  imports: [CommonModule, IonicModule, RouterModule.forChild(routes)],
})
export class WebsiteModule {}
