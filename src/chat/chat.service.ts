import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationService } from '../notification/notification.service';

@Injectable()
export class ChatService {
  constructor(
    private prisma: PrismaService,
    private notificationService: NotificationService,
  ) {}

  /// Helper to lookup property details across all tables
  private async resolvePropertyInfo(propertyId: number) {
    if (!propertyId || propertyId <= 0) return null;

    try {
      // 1. Check PGDetails
      const pg = await this.prisma.pGDetails.findUnique({
        where: { id: propertyId },
        select: { propertyName: true, locality: true, city: true, images: true, propertyType: true },
      }).catch(() => null);
      if (pg) {
        return {
          title: pg.propertyName || `PG in ${pg.locality || pg.city || 'Property'}`,
          locality: pg.locality || pg.city || '',
          city: pg.city || '',
          image: pg.images?.[0] || null,
          propertyType: 'PG',
        };
      }

      // 2. Check Apartment
      const apt = await this.prisma.apartment.findUnique({
        where: { id: propertyId },
        select: { bhkType: true, buildingType: true, apartmentType: true, locality: true, city: true, images: true, expectedRent: true, deposit: true },
      }).catch(() => null);
      if (apt) {
        const title = `${apt.bhkType || ''} ${apt.buildingType || apt.apartmentType || 'Apartment'}`.trim();
        return {
          title: title || 'Apartment',
          locality: apt.locality || apt.city || '',
          city: apt.city || '',
          image: apt.images?.[0] || null,
          propertyType: 'Apartment',
          price: apt.expectedRent || 0,
          deposit: apt.deposit || 0,
          bhk: apt.bhkType || '',
        };
      }

      // 3. Check Commercial
      const com = await this.prisma.commercial.findUnique({
        where: { id: propertyId },
        select: { buildingType: true, commercialPropertyType: true, propertyType: true, locality: true, city: true, images: true, expectedRent: true, deposit: true },
      }).catch(() => null);
      if (com) {
        return {
          title: com.buildingType || com.commercialPropertyType || com.propertyType || 'Commercial Space',
          locality: com.locality || com.city || '',
          city: com.city || '',
          image: com.images?.[0] || null,
          propertyType: 'Commercial',
          price: com.expectedRent || 0,
          deposit: com.deposit || 0,
        };
      }

      // 4. Check Flatmate
      const flat = await this.prisma.flatmate.findUnique({
        where: { id: propertyId },
        select: { roomType: true, bhkType: true, apartmentName: true, locality: true, city: true, images: true, expectedRent: true, expectedDeposit: true },
      }).catch(() => null);
      if (flat) {
        return {
          title: `${flat.roomType || flat.bhkType || ''} in ${flat.apartmentName || 'Flat'}`.trim() || 'Flatmate Space',
          locality: flat.locality || flat.city || '',
          city: flat.city || '',
          image: flat.images?.[0] || null,
          propertyType: 'Flatmate',
          price: flat.expectedRent || 0,
          deposit: flat.expectedDeposit || 0,
        };
      }
    } catch (_) {}

    return null;
  }

  /// ✅ SEND MESSAGE
  async sendMessage(data: {
    senderId: number;
    receiverId: number;
    propertyId: number;
    message: string;
  }) {
    const senderId = Number(data.senderId);
    const receiverId = Number(data.receiverId);
    const propertyId = Number(data.propertyId);
    const message = (data.message || '').trim();

    if (!senderId || !receiverId || !message) {
      throw new BadRequestException('Invalid message data (senderId, receiverId, and message required)');
    }

    const created = await this.prisma.message.create({
      data: {
        senderId,
        receiverId,
        propertyId: propertyId || 0,
        message,
      },
      include: {
        sender: {
          select: { id: true, name: true, mobile: true },
        },
        receiver: {
          select: { id: true, name: true, mobile: true },
        },
      },
    });

    // Send real notification to recipient safely
    try {
      const senderName = created.sender?.name || created.sender?.mobile || 'A user';
      await this.notificationService.send({
        recipientId: receiverId,
        title: `💬 New Message from ${senderName}`,
        body: message.length > 80 ? `${message.substring(0, 77)}...` : message,
        category: 'chat',
      }).catch(() => {});
    } catch (_) {}

    return created;
  }

  /// ✅ GET MESSAGES BETWEEN 2 USERS (SAFE)
  async getMessages(
    propertyId: number,
    userId: number,
    otherUserId: number,
  ) {
    const pid = Number(propertyId);
    const uid = Number(userId);
    const oid = Number(otherUserId);

    if (!uid || !oid) {
      throw new BadRequestException('Invalid parameters');
    }

    let whereCondition: any = {
      OR: [
        { senderId: uid, receiverId: oid },
        { senderId: oid, receiverId: uid },
      ],
    };

    if (pid && pid > 0) {
      whereCondition.propertyId = pid;
    }

    let messages = await this.prisma.message.findMany({
      where: whereCondition,
      orderBy: { createdAt: 'asc' },
    });

    // If no messages found for specific propertyId, fall back to all messages between these users
    if (messages.length === 0 && pid && pid > 0) {
      messages = await this.prisma.message.findMany({
        where: {
          OR: [
            { senderId: uid, receiverId: oid },
            { senderId: oid, receiverId: uid },
          ],
        },
        orderBy: { createdAt: 'asc' },
      });
    }

    return messages;
  }

  /// ✅ CHAT LIST (LATEST MESSAGE PER USER WITH PROPERTY ENRICHMENT)
  async getChatList(userId: number) {
    const uid = Number(userId);
    if (!uid) return [];

    const messages = await this.prisma.message.findMany({
      where: {
        OR: [
          { senderId: uid },
          { receiverId: uid },
        ],
      },
      orderBy: {
        createdAt: 'desc',
      },
      include: {
        sender: true,
        receiver: true,
      },
    });

    const map = new Map<number, any>();

    for (const msg of messages) {
      const isSender = msg.senderId === uid;
      const otherUser = isSender ? msg.receiver : msg.sender;

      if (otherUser && !map.has(otherUser.id)) {
        map.set(otherUser.id, {
          ...msg,
          otherUserId: otherUser.id,
          otherUserName: otherUser.name || otherUser.mobile || 'User',
          ownerId: isSender ? otherUser.id : uid,
          renterId: isSender ? uid : otherUser.id,
        });
      }
    }

    const chatItems = Array.from(map.values());

    // Enrich with property details
    return Promise.all(
      chatItems.map(async (chat) => {
        const propInfo = await this.resolvePropertyInfo(chat.propertyId);
        return {
          ...chat,
          propertyName: propInfo?.title || `Property #${chat.propertyId}`,
          propertyTitle: propInfo?.title || `Property #${chat.propertyId}`,
          locality: propInfo?.locality || '',
          city: propInfo?.city || '',
          propertyImage: propInfo?.image || null,
          property: propInfo ? {
            title: propInfo.title,
            location: [propInfo.locality, propInfo.city].filter(Boolean).join(', '),
            price: (propInfo as any).price || 0,
            deposit: (propInfo as any).deposit || 0,
            bhk: (propInfo as any).bhk || 'Space',
          } : undefined,
        };
      })
    );
  }
}