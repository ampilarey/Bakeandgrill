@extends('layouts.pdf')

@section('title', 'Delivery note ' . $delivery->delivery_number)
@section('doc_type', 'Delivery note')
@section('doc_number', $delivery->delivery_number)
@section('doc_status', $delivery->carried_from_id ? 'Left at the shop' : 'Sent')
@section('doc_status_class', 'sent')

@section('meta')
<div class="pdf-meta-grid">
    <div class="pdf-meta-col">
        <div class="pdf-meta-label">Delivered to</div>
        <div class="pdf-meta-value"><strong>{{ $delivery->tradeAccount?->shop_name }}</strong></div>
        @if ($delivery->tradeAccount?->contact_name)
            <div class="pdf-meta-value">{{ $delivery->tradeAccount->contact_name }}</div>
        @endif
        @if ($delivery->tradeAccount?->contact_phone)
            <div class="pdf-meta-value">{{ $delivery->tradeAccount->contact_phone }}</div>
        @endif
    </div>
    <div class="pdf-meta-col">
        <div class="pdf-meta-label">Details</div>
        <div class="pdf-meta-value">Date: {{ optional($delivery->dispatched_at)->format('d M Y, g:i A') }}</div>
        @if ($delivery->driver_name)
            <div class="pdf-meta-value">Brought by: {{ $delivery->driver_name }}</div>
        @endif
        <div class="pdf-meta-value">{{ $firm ? 'Sold to the shop' : 'Sale or return: pay for what sells' }}</div>
    </div>
</div>
@endsection

@section('content')
<table class="pdf-table">
    <thead>
        <tr>
            <th>Item</th>
            <th class="center">Qty</th>
            <th class="right">Price each</th>
            <th class="right">Value</th>
        </tr>
    </thead>
    <tbody>
        @foreach ($delivery->lines as $line)
            <tr>
                <td>{{ $line->item?->name }}@if ($line->variant) ({{ $line->variant->name }})@endif</td>
                <td class="center">{{ $line->qty_sent }}</td>
                <td class="right">{{ number_format($line->unit_price_laar / 100, 2) }}</td>
                <td class="right">{{ number_format($line->qty_sent * $line->unit_price_laar / 100, 2) }}</td>
            </tr>
        @endforeach
        <tr>
            <td><strong>Total</strong></td>
            <td class="center"><strong>{{ $delivery->lines->sum('qty_sent') }}</strong></td>
            <td></td>
            <td class="right"><strong>MVR {{ number_format($delivery->stampedValueLaar() / 100, 2) }}</strong></td>
        </tr>
    </tbody>
</table>

<p style="margin-top: 14px; font-size: 10px; color: #6b5d4f;">
    Price each is what the shop pays us for each one sold.
    @unless ($firm) Goods not sold stay ours and are counted at the next visit. @endunless
</p>

<table style="width: 100%; margin-top: 46px; font-size: 10px;">
    <tr>
        <td style="width: 46%; border-top: 1px solid #1c1408; padding-top: 6px;">Received by (name and signature)</td>
        <td style="width: 8%;"></td>
        <td style="width: 46%; border-top: 1px solid #1c1408; padding-top: 6px;">Delivered by</td>
    </tr>
</table>
@endsection
