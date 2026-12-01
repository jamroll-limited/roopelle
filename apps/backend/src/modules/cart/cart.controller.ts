import { Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { addCartItemSchema, applyCouponSchema, cartShippingSchema, updateCartItemSchema, wishlistItemSchema } from '@roopelle/shared';
import type { Response } from 'express';
import { RateLimit, type AppRequest } from '../../common/auth.js';
import { ZBody } from '../../common/zod.js';
import { CartService } from './cart.service.js';
import { WishlistService } from './wishlist.service.js';

@Controller()
export class CartController {
  constructor(private readonly cart: CartService, private readonly wishlist: WishlistService) {}
  @Get('cart') async get(@Req() req: AppRequest) { return this.cart.dto(await this.cart.find(req), { userId: req.user?.id }); }
  @RateLimit(120, 60) @Post('cart/items') add(@ZBody(addCartItemSchema) b: { variantId: string; quantity: number }, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) { return this.cart.add(req, res, b.variantId, b.quantity); }
  @Patch('cart/items/:id') update(@Param('id') id: string, @ZBody(updateCartItemSchema) b: { quantity: number }, @Req() req: AppRequest) { return this.cart.update(req, id, b.quantity); }
  @Delete('cart/items/:id') remove(@Param('id') id: string, @Req() req: AppRequest) { return this.cart.update(req, id, 0); }
  @RateLimit(20, 60) @HttpCode(200) @Post('cart/coupon') coupon(@ZBody(applyCouponSchema) b: { code: string }, @Req() req: AppRequest) { return this.cart.setCoupon(req, b.code); }
  @Delete('cart/coupon') removeCoupon(@Req() req: AppRequest) { return this.cart.setCoupon(req, null); }
  @Put('cart/shipping') shipping(@ZBody(cartShippingSchema) b: { district?: string; shippingMethodId?: string; packagingOptionId?: string }, @Req() req: AppRequest) { return this.cart.setShipping(req, b); }
  @Get('wishlist') wl(@Req() req: AppRequest) { return this.wishlist.get(req); }
  @RateLimit(60, 60) @Post('wishlist/items') wlAdd(@ZBody(wishlistItemSchema) b: { productId: string }, @Req() req: AppRequest, @Res({ passthrough: true }) res: Response) { return this.wishlist.add(req, res, b.productId); }
  @Delete('wishlist/items/:productId') wlRemove(@Param('productId') id: string, @Req() req: AppRequest) { return this.wishlist.remove(req, id); }
}
